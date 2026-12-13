import { X509Certificate } from 'node:crypto';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { makeCertificate } from '../src/certificate.js';
import { openGate, openPassage } from '../src/gate.js';
import {
  certificateAnswer,
  certificateVerifier,
  keyName,
  keyPath,
  restoreKey,
  saveKey,
  secretLines,
} from '../src/key.js';
import { MemoryCache } from './helpers/memory-cache.js';
import { ServiceClient, startService } from './helpers/service.js';

const service = await startService();
const endpoint = service.endpoint;
afterAll(() => service.close());

const workspace = () => mkdtempSync(join(tmpdir(), 'actions-tunnel-key-'));

describe('keyName', () => {
  it('names a key for each attempt of a run, under the name of the host', () => {
    expect(keyName('main', '12', '3')).toBe('actions-tunnel-key-main:12-3');
    expect(keyName('main')).toBe(
      `actions-tunnel-key-main:${process.env.GITHUB_RUN_ID ?? '0'}-${process.env.GITHUB_RUN_ATTEMPT ?? '1'}`,
    );
  });

  it('takes the name of its scope, and so does the path of its file', () => {
    expect(keyName('main', '12', '3', 'cache')).toBe('cache-key-main:12-3');
    expect(keyPath()).toBe('.actions-tunnel-key/key');
    expect(keyPath('cache')).toBe('.cache-key/key');
  });
});

describe('saveKey and restoreKey', () => {
  it('keep the keys of two scopes with the same id apart', async () => {
    const [host, worker] = [workspace(), workspace()];
    const cache = new MemoryCache(host);
    const mine = await saveKey('main', cache, host, 'cache');
    const theirs = await saveKey('main', cache, host);
    expect(mine).not.toEqual(theirs);
    await expect(restoreKey('main', cache.in(worker), { workspace: worker, scope: 'cache' })).resolves.toEqual(mine);
    await expect(restoreKey('main', cache.in(worker), { workspace: worker })).resolves.toEqual(theirs);
    expect(new Set(cache.paths.flat())).toEqual(new Set(['.cache-key/key', keyPath()]));
    await expect(saveKey('main', cache, host, 'No')).rejects.toThrow('not "No"');
    await expect(restoreKey('main', cache, { scope: 'No' })).rejects.toThrow('not "No"');
  });

  it('pass a new key from the host to a worker on another runner, and leave no file behind', async () => {
    const [host, worker] = [workspace(), workspace()];
    const cache = new MemoryCache(host);
    const key = await saveKey('main', cache, host);
    expect(key.cert).toMatch(/^-----BEGIN CERTIFICATE-----\n/);
    expect(key.key).toMatch(/^-----BEGIN PRIVATE KEY-----\n/);
    expect(new X509Certificate(key.cert).subject).toBe('CN=actions-tunnel-worker');
    expect(await saveKey('other', cache, host)).not.toEqual(key);
    expect(existsSync(join(host, '.actions-tunnel-key'))).toBe(false);

    await expect(restoreKey('main', cache.in(worker), { workspace: worker })).resolves.toEqual(key);
    expect(existsSync(join(worker, '.actions-tunnel-key'))).toBe(false);
    // The cache ties entries to their paths, so every system gives the same one.
    expect(new Set(cache.paths.flat())).toEqual(new Set([keyPath()]));
  });

  it('uses the workspace of the job', async () => {
    const dir = workspace();
    const previous = process.env.GITHUB_WORKSPACE;
    process.env.GITHUB_WORKSPACE = dir;
    try {
      const cache = new MemoryCache(dir);
      const key = await saveKey('main', cache);
      await expect(restoreKey('main', cache)).resolves.toEqual(key);
    } finally {
      if (previous === undefined) delete process.env.GITHUB_WORKSPACE;
      else process.env.GITHUB_WORKSPACE = previous;
    }
  });

  it('fails rather than leave the service open when the cache does not take the key', async () => {
    const dir = workspace();
    const cache = new MemoryCache(dir);
    cache.refuses = true;
    await expect(saveKey('main', cache, dir)).rejects.toThrow(
      'The host could not save the key that workers prove themselves with in the Actions cache, so it runs nothing rather than leave the service open; set auth to none to run without it.',
    );
    expect(existsSync(join(dir, '.actions-tunnel-key'))).toBe(false);
  });

  it('looks again for a key that the cache does not list yet', async () => {
    const dir = workspace();
    const cache = new MemoryCache(dir);
    const key = await saveKey('main', cache, dir);
    cache.misses = 2;
    await expect(restoreKey('main', cache, { workspace: dir, attempts: 3, delayMs: 1 })).resolves.toEqual(key);
  });

  it('fails when the cache has no key, or holds something else', async () => {
    const dir = workspace();
    const cache = new MemoryCache(dir);
    await expect(restoreKey('main', cache, { workspace: dir, attempts: 2, delayMs: 1 })).rejects.toThrow(
      'This worker could not restore the key that the host saved in the Actions cache to prove that it belongs to the run.',
    );
    expect(cache.paths).toHaveLength(2);

    for (const held of ['not a key', '{}', JSON.stringify({ cert: 'x', key: 'y' })]) {
      cache.entries.set(keyName('main'), held);
      await expect(restoreKey('main', cache, { workspace: dir })).rejects.toThrow(
        'The Actions cache holds no key where the host saved one for this run.',
      );
    }
    cache.entries.set(keyName('main'), 'not a key');
    await expect(restoreKey('main', cache, { workspace: dir })).rejects.toThrow(
      'The Actions cache holds no key where the host saved one for this run.',
    );
    expect(existsSync(join(dir, '.actions-tunnel-key'))).toBe(false);
  });
});

describe('secretLines', () => {
  it('are the lines of the private key, and not its header or footer', async () => {
    const { key } = await makeCertificate();
    const lines = secretLines(key);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('')).toBe(
      key
        .split('\n')
        .filter((line) => !line.startsWith('-----') && line !== '')
        .join(''),
    );
    expect(lines.every((line) => !line.includes('-----'))).toBe(true);
  });
});

describe('certificateAnswer and certificateVerifier', () => {
  it('accept the answer that says the client has a certificate, and nothing else', async () => {
    const answer = await certificateAnswer('challenge');
    const context = { service: 'main', authorized: true };
    await expect(certificateVerifier(answer, 'challenge', context)).resolves.toBeUndefined();
    for (const wrong of ['', 'password', 'certificate ']) {
      await expect(certificateVerifier(wrong, 'challenge', context)).rejects.toThrow(
        'The client did not answer with the certificate of this run.',
      );
    }
  });

  it('refuse the answer from a client that did not show the certificate', async () => {
    await expect(
      certificateVerifier('certificate', 'challenge', { service: 'main', authorized: false }),
    ).rejects.toThrow('The client did not show the certificate of this run.');
  });
});

describe('a gate with a client certificate', () => {
  const closers: (() => void)[] = [];
  afterEach(() => closers.splice(0).forEach((close) => close()));

  async function opened() {
    const server = await makeCertificate();
    const client = await makeCertificate(new Date(), 'actions-tunnel-worker');
    const gate = await openGate({ main: endpoint }, certificateVerifier, {
      timeoutMs: 2_000,
      certificate: server,
      clients: client.cert,
    });
    closers.push(() => gate.close());
    return { server, client, remote: { host: '127.0.0.1', port: gate.port } };
  }

  it('lets a worker with the certificate through to the service', async () => {
    const { server, client, remote } = await opened();
    const passage = await openPassage(remote, 'main', certificateAnswer, {
      timeoutMs: 2_000,
      trust: server.cert,
      identity: client,
    });
    closers.push(() => passage.close());
    await passage.check();
    const connection = await ServiceClient.open(passage, 5_000);
    try {
      expect(await connection.ask('hello')).toBe('echo: hello');
    } finally {
      connection.close();
    }
  });

  it('has to speak TLS to check certificates', async () => {
    const { cert } = await makeCertificate();
    await expect(openGate({ main: endpoint }, certificateVerifier, { clients: cert })).rejects.toThrow(
      'A gate that checks the certificates of clients must speak TLS.',
    );
  });

  it('refuses a worker without one, and one with another, before it can send a line', async () => {
    const { server, remote } = await opened();
    const stranger = await makeCertificate(new Date(), 'actions-tunnel-worker');
    const expected = (suffix: string) =>
      `The host closed the connection before it greeted this worker, which it does when it does not accept the certificate of this job${suffix}.`;
    for (const [identity, suffix] of [
      [undefined, ', which has none'],
      [stranger, ''],
    ] as const) {
      const outsider = await openPassage(remote, 'main', certificateAnswer, {
        timeoutMs: 2_000,
        trust: server.cert,
        ...(identity ? { identity } : {}),
      });
      closers.push(() => outsider.close());
      await expect(outsider.check()).rejects.toThrow(expected(suffix));
    }
  });
});
