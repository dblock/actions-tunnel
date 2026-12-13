import { X509Certificate } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import * as actionsCache from '@actions/cache';
import {
  actionsKeyCache,
  hostChannel,
  joinChannel,
  type HostedChannel,
  type HostOptions,
  type JoinedChannel,
} from '../src/channel.js';
import { discoverChannelEndpoint, parseChannelEndpoint } from '../src/endpoint.js';
import type { TunnelKind } from '../src/tunnels/index.js';
import { MemoryArtifacts } from './helpers/artifacts.js';
import { MemoryCache } from './helpers/memory-cache.js';
import { ServiceClient, startService } from './helpers/service.js';

vi.mock('@actions/cache', () => ({ restoreCache: vi.fn(async () => 'key'), saveCache: vi.fn(async () => 7) }));

const service = await startService();
const endpoint = service.endpoint;
afterAll(() => service.close());

// Finds what the host published in its artifacts.
function discover(id: string, artifacts: MemoryArtifacts) {
  return discoverChannelEndpoint(id, 1_000, 10, () => undefined, parseChannelEndpoint, artifacts.client());
}

const workspace = () => mkdtempSync(join(tmpdir(), 'actions-tunnel-channel-'));

// A tunnel that goes nowhere: its public address is the local port that it is given, and it counts how often it stops.
function loopback() {
  const tunnel = { opened: [] as number[], stops: 0 };
  const kind: TunnelKind = {
    name: 'loopback',
    server: 'localhost',
    open: async (port) => {
      tunnel.opened.push(port);
      return { host: '127.0.0.1', port, stop: () => tunnel.stops++ };
    },
  };
  return { kind, tunnel };
}

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

// Hosts a channel in front of the test service, with the key cache in memory, and publishes where workers look.
function host(extra: Partial<HostOptions> = {}) {
  const logs: string[] = [];
  const warnings: string[] = [];
  const hidden: string[] = [];
  const artifacts = new MemoryArtifacts();
  const { kind, tunnel } = loopback();
  const here = workspace();
  const cache = new MemoryCache(here);
  const channel = hostChannel({
    id: 'main',
    auth: 'key',
    encrypt: true,
    tunnel: { kind, server: 'localhost' },
    port: endpoint.port,
    keyCache: cache,
    cacheAvailable: true,
    log: (line) => logs.push(line),
    warn: (line) => warnings.push(line),
    hide: (secret) => hidden.push(secret),
    env: {},
    workspace: here,
    artifacts: artifacts.client(),
    ...extra,
  });
  closers.push(() => channel.close());
  return { channel, logs, warnings, hidden, artifacts, tunnel, cache };
}

async function joinedBy(hosted: ReturnType<typeof host>, id = 'main', scope?: string) {
  const published = await discover(id, hosted.artifacts);
  const elsewhere = workspace();
  const hidden: string[] = [];
  const joined = await joinChannel(published, {
    id,
    keyCache: hosted.cache.in(elsewhere),
    log: () => undefined,
    hide: (secret) => hidden.push(secret),
    workspace: elsewhere,
    ...(scope === undefined ? {} : { scope }),
  });
  closers.push(() => joined.close());
  return { joined, published, hidden };
}

// Talks to the service from the host's side of the channel, and from a worker's.
async function exchange(hosted: HostedChannel, joined: JoinedChannel): Promise<string[]> {
  const fromHost = await ServiceClient.open(await hosted.reach(), 5_000);
  const fromWorker = await ServiceClient.open(joined.endpoint, 5_000);
  try {
    return [await fromHost.ask('from-host'), await fromWorker.ask('from-worker')];
  } finally {
    fromHost.close();
    fromWorker.close();
  }
}

describe('hostChannel and joinChannel', () => {
  it('carry a service from the host to a worker through a gate that the cache key opens, with TLS', async () => {
    const hosted = host();
    expect(hosted.channel).toMatchObject({ auth: 'key', encrypted: true });
    await hosted.channel.publish({ purpose: 'demo' });
    const { joined, published, hidden } = await joinedBy(hosted);

    expect(published).toMatchObject({ extra: { purpose: 'demo' }, auth: 'key', host: '127.0.0.1' });
    expect(published.port).not.toBe(endpoint.port);
    expect(published.cert).toMatch(/^-----BEGIN CERTIFICATE-----/);
    expect(joined.endpoint.port).not.toBe(published.port);
    await expect(exchange(hosted.channel, joined)).resolves.toEqual(['echo: from-host', 'echo: from-worker']);

    // The private key stays out of the logs of both sides, line by line, and out of what is published.
    expect(hosted.hidden.length).toBeGreaterThan(0);
    expect(hidden).toEqual(hosted.hidden);
    for (const line of hosted.hidden) {
      expect(JSON.stringify([hosted.logs, hosted.warnings, published])).not.toContain(line);
    }
    expect(hosted.logs).toContain(
      'Workers prove that they belong to this run with a key that the host saved in the Actions cache.',
    );
    expect(hosted.tunnel.opened).toHaveLength(1);
  });

  it('puts its names under the scope that it is given, which workers must share', async () => {
    const hosted = host({ scope: 'cache' });
    await hosted.channel.publish({ purpose: 'demo' });
    const { joined, published } = await joinedBy(hosted, 'main', 'cache');
    await expect(exchange(hosted.channel, joined)).resolves.toEqual(['echo: from-host', 'echo: from-worker']);
    expect([...hosted.cache.entries.keys()]).toEqual([expect.stringMatching(/^cache-key-main:/)]);
    expect(published.cert).toMatch(/^-----BEGIN CERTIFICATE-----/);
    expect(new X509Certificate(published.cert!).subject).toBe('CN=cache');
  });

  it('rejects a scope that is not lower case words joined by hyphens, on either side', async () => {
    expect(() => host({ scope: 'Cache' })).toThrow('not "Cache"');
    const hosted = host();
    await hosted.channel.publish({ purpose: 'demo' });
    const published = await discover('main', hosted.artifacts);
    await expect(
      joinChannel(published, {
        id: 'main',
        keyCache: hosted.cache,
        log: () => undefined,
        hide: () => undefined,
        scope: 'a b',
      }),
    ).rejects.toThrow('not "a b"');
  });

  it('takes TLS with a key, so it runs nothing rather than send the traffic in the clear with encrypt false', () => {
    const { tunnel } = host();
    expect(() => host({ encrypt: false })).toThrow(
      'Workers prove themselves with a certificate when auth is key, which takes TLS, so the host runs nothing rather than send the traffic in the clear; set encrypt to true, or auth to oidc or none.',
    );
    expect(tunnel.opened).toEqual([]);
  });

  it('puts nothing in front of the service with auth none, and joining returns the public address', async () => {
    const hosted = host({ auth: 'none' });
    expect(hosted.channel).toMatchObject({ auth: 'none', encrypted: false });
    expect(hosted.warnings).toEqual([]);
    await hosted.channel.publish({ purpose: 'demo' });
    const { joined, published } = await joinedBy(hosted);
    expect(published).toMatchObject({ auth: 'none', port: endpoint.port });
    expect(published.cert).toBeUndefined();
    expect(joined.endpoint).toEqual(published);
    expect(await hosted.channel.reach()).toMatchObject({ host: '127.0.0.1', port: endpoint.port });
    await expect(exchange(hosted.channel, joined)).resolves.toEqual(['echo: from-host', 'echo: from-worker']);
    expect(() => joined.close()).not.toThrow();
  });

  it('fails at once when the run cannot be gated as auth asks, before it opens anything', () => {
    const { kind, tunnel } = loopback();
    expect(() =>
      hostChannel({
        id: 'main',
        auth: 'key',
        encrypt: true,
        tunnel: { kind, server: 'localhost' },
        port: endpoint.port,
        keyCache: new MemoryCache(workspace()),
        cacheAvailable: false,
        log: () => undefined,
        warn: () => undefined,
        hide: () => undefined,
        env: {},
      }),
    ).toThrow('This runner has no Actions cache to keep a key in, and auth is key');
    expect(tunnel.opened).toEqual([]);
  });

  it('times the tunnel, and stops it and the gate when it closes', async () => {
    const phases: string[] = [];
    const hosted = host({
      time: async (phase, work) => {
        phases.push(phase);
        return work;
      },
    });
    await hosted.channel.opened;
    expect(phases).toEqual(['tunnel']);
    await hosted.channel.close();
    expect(hosted.tunnel.stops).toBe(1);
    await hosted.channel.close();
  });

  it('passes on why the tunnel failed, and cleans up after it', async () => {
    const failing: TunnelKind = {
      name: 'failing',
      server: 'localhost',
      open: async () => {
        throw new Error('The tunnel did not open.');
      },
    };
    const hosted = host({ tunnel: { kind: failing, server: 'localhost' } });
    await expect(hosted.channel.opened).rejects.toThrow('The tunnel did not open.');
    await expect(hosted.channel.publish({ purpose: 'demo' })).rejects.toThrow('The tunnel did not open.');
    await expect(hosted.channel.close()).resolves.toBeUndefined();
  });

  it('refuses a worker that is given another certificate than the host made', async () => {
    const hosted = host();
    await hosted.channel.publish({ purpose: 'demo' });
    const other = host();
    await other.channel.publish({ purpose: 'demo' });
    const published = await discover('main', hosted.artifacts);
    const stranger = await discover('main', other.artifacts);
    const elsewhere = workspace();
    await expect(
      joinChannel(
        { ...published, ...(stranger.cert === undefined ? {} : { cert: stranger.cert }) },
        {
          id: 'main',
          keyCache: hosted.cache.in(elsewhere),
          log: () => undefined,
          hide: () => undefined,
          workspace: elsewhere,
        },
      ),
    ).rejects.toThrow("Could not open an encrypted connection to the host: the service's certificate is not the one");
  });
});

// Stands in for GitHub's token service and its keys: it signs a token for each audience that a job asks for, as the
// run that it is told to be, and publishes the public key where the gate looks for it.
async function issuer(run: () => Record<string, string>): Promise<Server> {
  const pair = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'test', alg: 'RS256' };
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url!, 'http://127.0.0.1');
      response.setHeader('Content-Type', 'application/json');
      if (url.pathname === '/.well-known/jwks') return response.end(JSON.stringify({ keys: [jwk] }));
      const value = await new SignJWT(run())
        .setProtectedHeader({ alg: 'RS256', kid: 'test' })
        .setIssuer(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
        .setAudience(url.searchParams.get('audience')!)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(pair.privateKey);
      response.end(JSON.stringify({ value }));
    })();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  closers.push(() => server.close());
  return server;
}

describe('hostChannel and joinChannel with OIDC', () => {
  const RUN = { repository_id: '100', run_id: '200', run_attempt: '1' };

  async function oidc(run: () => Record<string, string>) {
    const server = await issuer(run);
    vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}/token?v=1`);
    vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'runtime');
    closers.push(() => vi.unstubAllEnvs());
    const hosted = host({ auth: 'oidc', env: process.env });
    await hosted.channel.publish({ purpose: 'demo' });
    return hosted;
  }

  it('lets in a job of the same run with a token for the challenge, and carries the service through TLS', async () => {
    const hosted = await oidc(() => RUN);
    expect(hosted.channel).toMatchObject({ auth: 'oidc', encrypted: true });
    const { joined, published } = await joinedBy(hosted);
    expect(published).toMatchObject({ auth: 'oidc' });
    expect(published.cert).toMatch(/^-----BEGIN CERTIFICATE-----/);
    await expect(exchange(hosted.channel, joined)).resolves.toEqual(['echo: from-host', 'echo: from-worker']);
    expect(hosted.hidden).toEqual([]);
  });

  it('refuses a job that has a token for another run, and says why', async () => {
    let run = RUN as Record<string, string>;
    const hosted = await oidc(() => run);
    // The host's own token named its run when the channel opened, so the next token is the one of another run.
    await hosted.channel.opened;
    run = { ...RUN, run_id: '201' };
    await expect(joinedBy(hosted)).rejects.toThrow('The token is for another run.');
  });
});

describe('actionsKeyCache', () => {
  it('saves and restores through the Actions cache, for every system', async () => {
    await expect(actionsKeyCache.restore(['.key/key'], 'name')).resolves.toBe('key');
    expect(actionsCache.restoreCache).toHaveBeenCalledWith(['.key/key'], 'name', [], {}, true);
    await expect(actionsKeyCache.save(['.key/key'], 'name')).resolves.toBe(7);
    expect(actionsCache.saveCache).toHaveBeenCalledWith(['.key/key'], 'name', {}, true);
  });
});
