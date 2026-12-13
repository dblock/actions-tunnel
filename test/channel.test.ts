import { X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as actionsCache from '@actions/cache';
import {
  actionsKeyCache,
  hostChannel,
  joinChannel,
  joinOutside,
  type HostedChannel,
  type HostOptions,
  type JoinedChannel,
} from '../src/channel.js';
import type { TunnelEvent } from '../src/events.js';
import { discoverChannelEndpoint, parseChannelEndpoint } from '../src/endpoint.js';
import type { TunnelKind } from '../src/tunnels/index.js';
import { MemoryArtifacts } from './helpers/artifacts.js';
import { issuer } from './helpers/issuer.js';
import { MemoryCache } from './helpers/memory-cache.js';
import { BANNER, ServiceClient, startService } from './helpers/service.js';
import { openPassage } from '../src/gate.js';
import { audience, requestToken } from '../src/oidc.js';
import { sshAnswer } from '../src/ssh-answer.js';
import { hasOpenSsh, keysOf, makeKey, SKIPPED, temporaryDirectory, type TestKey } from './helpers/ssh.js';

vi.mock('@actions/cache', () => ({ restoreCache: vi.fn(async () => 'key'), saveCache: vi.fn(async () => 7) }));

// Two services that tell themselves apart by their banners.
const service = await startService();
const second = await startService('second ready');
const services = { db: service.port, cache: second.port };
const banners: Record<string, string> = { db: BANNER, cache: 'second ready' };
afterAll(() => Promise.all([service.close(), second.close()]));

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
    services,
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

// Talks to each service from the host's side of the channel, and from a worker's, and reads the banner that tells which
// service answered.
async function exchange(hosted: HostedChannel, joined: JoinedChannel): Promise<Record<string, string[]>> {
  const reached = await hosted.reach();
  const answers: Record<string, string[]> = {};
  for (const name of Object.keys(joined.services)) {
    const fromHost = await ServiceClient.open(reached[name]!, 5_000, banners[name]);
    const fromWorker = await ServiceClient.open(joined.services[name]!, 5_000, banners[name]);
    try {
      answers[name] = [await fromHost.ask('from-host'), await fromWorker.ask('from-worker')];
    } finally {
      fromHost.close();
      fromWorker.close();
    }
  }
  return answers;
}

const both = {
  db: ['echo: from-host', 'echo: from-worker'],
  cache: ['echo: from-host', 'echo: from-worker'],
};

describe('hostChannel and joinChannel', () => {
  it('carry a service from the host to a worker through a gate that the cache key opens, with TLS', async () => {
    const hosted = host();
    expect(hosted.channel).toMatchObject({ auth: 'key', encrypted: true });
    await hosted.channel.publish({ purpose: 'demo' });
    const { joined, published, hidden } = await joinedBy(hosted);

    expect(published).toMatchObject({
      extra: { purpose: 'demo' },
      auth: 'key',
      host: '127.0.0.1',
      services: ['db', 'cache'],
    });
    // The ports of the services stay on the host.
    expect(JSON.stringify(published)).not.toContain(String(service.port));
    expect(published.port).not.toBe(service.port);
    expect(published.cert).toMatch(/^-----BEGIN CERTIFICATE-----/);
    expect(Object.keys(joined.services)).toEqual(['db', 'cache']);
    expect(joined.services.db!.port).not.toBe(joined.services.cache!.port);
    await expect(exchange(hosted.channel, joined)).resolves.toEqual(both);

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
    await expect(exchange(hosted.channel, joined)).resolves.toEqual(both);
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

  it.each([true, false])('routes by name without proof or TLS with auth none and encrypt %s', async (encrypt) => {
    const hosted = host({ auth: 'none', encrypt });
    expect(hosted.channel).toMatchObject({ auth: 'none', encrypted: false });
    expect(hosted.warnings).toEqual([]);
    await hosted.channel.publish({ purpose: 'demo' });
    const { joined, published } = await joinedBy(hosted);
    expect(published).toMatchObject({ auth: 'none', services: ['db', 'cache'] });
    expect(published.port).not.toBe(service.port);
    expect(published.cert).toBeUndefined();
    await expect(exchange(hosted.channel, joined)).resolves.toEqual(both);
    expect(() => joined.close()).not.toThrow();
  });

  it('joins a subset of the services, and starts no listener for the others', async () => {
    const hosted = host();
    await hosted.channel.publish();
    const published = await discover('main', hosted.artifacts);
    const elsewhere = workspace();
    const joined = await joinChannel(published, {
      id: 'main',
      keyCache: hosted.cache.in(elsewhere),
      log: () => undefined,
      hide: () => undefined,
      workspace: elsewhere,
      services: ['cache', 'cache'],
    });
    closers.push(() => joined.close());
    expect(Object.keys(joined.services)).toEqual(['cache']);
    const client = await ServiceClient.open(joined.services.cache!, 5_000, 'second ready');
    expect(await client.ask('x')).toBe('echo: x');
    client.close();
  });

  it('fails to join a service that the host did not publish, and names the ones that it did', async () => {
    const hosted = host();
    await hosted.channel.publish();
    const published = await discover('main', hosted.artifacts);
    const join = (names: string[]) =>
      joinChannel(published, {
        id: 'main',
        keyCache: hosted.cache,
        log: () => undefined,
        hide: () => undefined,
        services: names,
      });
    await expect(join(['db', 'queue'])).rejects.toThrow(
      'The host publishes no service "queue"; its services are db, cache.',
    );
    await expect(join([])).rejects.toThrow('A worker must join at least one service.');
  });

  it('needs at least one service, with names that are lower case letters, digits and hyphens', () => {
    const { tunnel } = host();
    expect(() => host({ services: {} })).toThrow('A channel needs at least one service.');
    expect(() => host({ services: { 'Web Server': 80 } })).toThrow(
      'The name of a service must be lower case letters and digits joined by hyphens, not "Web Server".',
    );
    expect(() => host({ services: { 'a--b': 80 } })).toThrow('not "a--b"');
    expect(tunnel.opened).toEqual([]);
  });

  it('reports the tunnel, the authentication and the connections as events, with no address or secret in them', async () => {
    const events: TunnelEvent[] = [];
    const hosted = host({ onEvent: (event) => void events.push(event) });
    await hosted.channel.publish();
    const { joined } = await joinedBy(hosted);
    const client = await ServiceClient.open(joined.services.db!, 5_000);
    expect(await client.ask('hi')).toBe('echo: hi');
    client.close();
    const mine = (event: TunnelEvent) => event.type === 'connection' && event.state === 'close' && event.bytesIn === 3;
    await expect.poll(() => events.some(mine)).toBe(true);
    await hosted.channel.close();
    expect(events.filter((event) => event.type === 'tunnel')).toEqual([
      { type: 'tunnel', state: 'starting', provider: 'loopback' },
      { type: 'tunnel', state: 'ready', provider: 'loopback' },
      { type: 'tunnel', state: 'closed', provider: 'loopback' },
    ]);
    // The jobs of the run have no login, and each connection was let in by an auth event before it opened.
    expect(events.filter((event) => event.type === 'auth')).toContainEqual({ type: 'auth', accepted: true });
    expect(events).toContainEqual({ type: 'connection', state: 'open', service: 'db' });
    expect(events.find(mine)).toEqual({
      type: 'connection',
      state: 'close',
      service: 'db',
      durationMs: expect.any(Number),
      bytesIn: 'hi\n'.length,
      bytesOut: `${BANNER}\necho: hi\n`.length,
    });
    const text = JSON.stringify(events);
    expect(text).not.toContain('127.0.0.1');
    expect(text).not.toContain('PRIVATE');
    expect(text).not.toContain('BEGIN');
  });

  it('does not close its tunnel again, or report it closed, when the tunnel never opened', async () => {
    const events: TunnelEvent[] = [];
    const failing: TunnelKind = {
      name: 'failing',
      server: 'localhost',
      open: () => Promise.reject(new Error('No tunnel.')),
    };
    const hosted = host({
      tunnel: { kind: failing, server: 'localhost' },
      onEvent: (event) => void events.push(event),
    });
    await expect(hosted.channel.opened).rejects.toThrow('No tunnel.');
    await hosted.channel.close();
    expect(events).toEqual([{ type: 'tunnel', state: 'starting', provider: 'failing' }]);
  });

  it('keeps working when its event handler throws', async () => {
    const hosted = host({
      onEvent: () => {
        throw new Error('The handler failed.');
      },
    });
    await hosted.channel.publish();
    const { joined } = await joinedBy(hosted);
    await expect(exchange(hosted.channel, joined)).resolves.toEqual(both);
  });

  it('keeps the services apart when one of them fails', async () => {
    const short = await startService('short ready');
    const hosted = host({ services: { db: service.port, short: short.port } });
    await hosted.channel.publish();
    const { joined } = await joinedBy(hosted);
    await short.close();
    await expect(ServiceClient.open(joined.services.short!, 2_000, 'short ready')).rejects.toThrow();
    const client = await ServiceClient.open(joined.services.db!, 5_000);
    expect(await client.ask('still here')).toBe('echo: still here');
    client.close();
  });

  it('names the service that does not answer when the host checks its own tunnel', async () => {
    const gone = await startService();
    const { port } = gone;
    await gone.close();
    const hosted = host({ services: { db: service.port, gone: port } });
    await expect(hosted.channel.reach()).rejects.toThrow(
      /^The service "gone" did not answer through the tunnel: The host refused the connection: Could not reach the service: .+\.$/,
    );
  });

  it('fails at once when the run cannot be gated as auth asks, before it opens anything', () => {
    const { kind, tunnel } = loopback();
    expect(() =>
      hostChannel({
        id: 'main',
        auth: 'key',
        encrypt: true,
        tunnel: { kind, server: 'localhost' },
        services,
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

describe('hostChannel and joinChannel with OIDC', () => {
  const RUN = { repository_id: '100', run_id: '200', run_attempt: '1' };

  async function oidc(run: () => Record<string, string>, encrypt = true) {
    const server = await issuer(run);
    vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}/token?v=1`);
    vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'runtime');
    closers.push(() => vi.unstubAllEnvs());
    const hosted = host({ auth: 'oidc', encrypt, env: process.env });
    await hosted.channel.publish({ purpose: 'demo' });
    return hosted;
  }

  it('lets in a job of the same run with a token for the challenge, and carries the service through TLS', async () => {
    const hosted = await oidc(() => RUN);
    expect(hosted.channel).toMatchObject({ auth: 'oidc', encrypted: true });
    const { joined, published } = await joinedBy(hosted);
    expect(published).toMatchObject({ auth: 'oidc' });
    expect(published.cert).toMatch(/^-----BEGIN CERTIFICATE-----/);
    await expect(exchange(hosted.channel, joined)).resolves.toEqual(both);
    expect(hosted.hidden).toEqual([]);
  });

  it('also carries the services without TLS when encrypt is false', async () => {
    const hosted = await oidc(() => RUN, false);
    expect(hosted.channel).toMatchObject({ auth: 'oidc', encrypted: false });
    expect(hosted.warnings).toEqual(["The service's traffic is not encrypted, since encrypt is false."]);
    const { joined, published } = await joinedBy(hosted);
    expect(published.cert).toBeUndefined();
    await expect(exchange(hosted.channel, joined)).resolves.toEqual(both);
  });

  it('tells a job that fails the proof nothing about the services, whichever it names', async () => {
    let run = RUN as Record<string, string>;
    const hosted = await oidc(() => run);
    const published = await discover('main', hosted.artifacts);
    await hosted.channel.opened;
    run = { ...RUN, run_id: '201' };
    for (const name of ['db', 'queue']) {
      const passage = await openPassage(published, name, (challenge) => requestToken(audience(challenge)), {
        trust: published.cert!,
      });
      closers.push(() => passage.close());
      const error = await passage.check().catch((caught: Error) => caught);
      expect((error as Error).message).toBe('The host refused the connection: The token is for another run.');
    }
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

describe('hostChannel with allowed logins', () => {
  const RUN = { repository_id: '100', run_id: '200', run_attempt: '1' };
  const dir = temporaryDirectory();
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  // The people that GitHub knows: alice and bob have keys, which the test makes with ssh-keygen where it is installed.
  let alice: TestKey;
  let bob: TestKey;
  let mallory: TestKey;
  beforeAll(() => {
    if (!hasOpenSsh) return;
    alice = makeKey(dir, 'alice');
    bob = makeKey(dir, 'bob');
    mallory = makeKey(dir, 'mallory');
  });

  // Connects from outside the run, as a laptop does: it has the endpoint and the certificate, and no key of the run.
  async function laptop(hosted: ReturnType<typeof host>, login: string, key: TestKey, name = 'db') {
    const published = await discover('main', hosted.artifacts);
    const passage = await openPassage(
      published,
      name,
      sshAnswer({ login, service: name, cert: published.cert!, key: key.file }),
      { trust: published.cert!, timeoutMs: 2_000 },
    );
    closers.push(() => passage.close());
    return passage;
  }

  describe.skipIf(!hasOpenSsh)(`with ssh-keygen (${SKIPPED})`, () => {
    const keys = () => keysOf({ alice: [alice], bob: [bob], mallory: [mallory] });

    it('lets an allowed login in from outside the run, beside the key of the run, and tells the others nothing', async () => {
      const hosted = host({ allow: ['Alice', 'bob', 'alice'], sshKeys: keys() });
      await hosted.channel.publish();
      const published = await discover('main', hosted.artifacts);
      expect(published.allow).toEqual(['alice', 'bob']);
      expect(published.auth).toBe('key');

      const { joined } = await joinedBy(hosted);
      await expect(exchange(hosted.channel, joined)).resolves.toEqual(both);

      for (const [login, key, name] of [
        ['alice', alice, 'db'],
        ['bob', bob, 'cache'],
      ] as const) {
        const passage = await laptop(hosted, login, key, name);
        const connection = await ServiceClient.open(passage, 5_000, banners[name]);
        try {
          expect(await connection.ask('from-laptop')).toBe('echo: from-laptop');
        } finally {
          connection.close();
        }
      }
      // Secrets of the run are not in what was published, and the allowed logins are.
      expect(JSON.stringify(published)).not.toContain('PRIVATE');
    });

    it('refuses a login that is not allowed, a key that is not its own, and the key of the run without a certificate', async () => {
      const hosted = host({ allow: ['alice'], sshKeys: keys() });
      await hosted.channel.publish();
      const refusal = 'The host refused the connection: The ssh answer is not accepted.';
      // Whatever service the stranger names, it hears the same.
      for (const name of ['db', 'queue']) {
        await expect((await laptop(hosted, 'mallory', mallory, name)).check()).rejects.toThrow(refusal);
        await expect((await laptop(hosted, 'alice', mallory, name)).check()).rejects.toThrow(refusal);
      }
      const published = await discover('main', hosted.artifacts);
      const claim = await openPassage(published, 'db', certificateAnswerOf, {
        trust: published.cert!,
        timeoutMs: 2_000,
      });
      closers.push(() => claim.close());
      await expect(claim.check()).rejects.toThrow(
        'The host refused the connection: The client did not show the certificate of this run.',
      );
      expect(hosted.logs.filter((line) => line.startsWith('Refused an ssh answer: '))).toHaveLength(4);
    });

    it('asks GitHub for the keys of a login once a minute, by default', async () => {
      const fetched: string[] = [];
      vi.stubGlobal('fetch', async (url: string) => {
        fetched.push(url);
        return new Response(`${alice.line}\n`, { status: 200 });
      });
      closers.push(() => vi.unstubAllGlobals());
      const hosted = host({ allow: ['alice'] });
      await hosted.channel.publish();
      await (await laptop(hosted, 'alice', alice)).check();
      await (await laptop(hosted, 'alice', alice)).check();
      expect(fetched).toEqual(['https://github.com/alice.keys']);
    });

    it('works beside OIDC tokens, which jobs of the run still use', async () => {
      const server = await issuer(() => RUN);
      vi.stubEnv(
        'ACTIONS_ID_TOKEN_REQUEST_URL',
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/token?v=1`,
      );
      vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'runtime');
      closers.push(() => vi.unstubAllEnvs());
      const hosted = host({ auth: 'oidc', allow: ['alice'], sshKeys: keys(), env: process.env });
      await hosted.channel.publish();
      expect(hosted.channel).toMatchObject({ auth: 'oidc', encrypted: true });
      const { joined } = await joinedBy(hosted);
      await expect(exchange(hosted.channel, joined)).resolves.toEqual(both);
      await (await laptop(hosted, 'alice', alice)).check();
      await expect((await laptop(hosted, 'bob', bob)).check()).rejects.toThrow('The ssh answer is not accepted.');
    });
  });

  it('takes TLS and a gate, so it runs nothing with encrypt false or auth none', () => {
    const { tunnel } = host();
    const reason =
      "The allowed logins prove themselves with a signature that is tied to the gate's certificate, which takes TLS, so the host runs nothing rather than send the traffic in the clear; set encrypt to true and auth to auto, oidc or key, or leave allow empty.";
    vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_URL', 'http://127.0.0.1:1/token?v=1');
    vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'runtime');
    closers.push(() => vi.unstubAllEnvs());
    expect(() => host({ allow: ['alice'], encrypt: false, auth: 'oidc', env: process.env })).toThrow(reason);
    expect(() => host({ allow: ['alice'], auth: 'none' })).toThrow(reason);
    expect(tunnel.opened).toEqual([]);
  });

  it('rejects a login that is not one, and publishes no allow list when it is empty', async () => {
    expect(() => host({ allow: ['a b'] })).toThrow('"a b" is not a GitHub login');
    const hosted = host({ allow: [] });
    await hosted.channel.publish();
    const published = await discover('main', hosted.artifacts);
    expect(published.allow).toBeUndefined();
  });
});

const certificateAnswerOf = async () => 'certificate';

describe('joinOutside', () => {
  it('joins every service with the answer that it is given, on the ports that it is given, and checks the gate', async () => {
    const hosted = host({ auth: 'none' });
    await hosted.channel.publish();
    const published = await discover('main', hosted.artifacts);
    // With no certificate there is nothing for a signature to be tied to.
    await expect(joinOutside(published, { log: () => undefined, answer: () => async () => 'none' })).rejects.toThrow(
      'The host publishes no certificate, so there is nothing for a signature to be tied to.',
    );
    const keyed = host();
    await keyed.channel.publish();
    const secured = await discover('main', keyed.artifacts);
    await expect(
      joinOutside(secured, { log: () => undefined, answer: () => async () => 'none', ports: { queue: 1 } }),
    ).rejects.toThrow('The host publishes no service "queue"; its services are db, cache.');
    await expect(
      joinOutside(secured, { log: () => undefined, answer: () => async () => 'none', scope: 'A B' }),
    ).rejects.toThrow('not "A B"');
    const asked: string[] = [];
    await expect(
      joinOutside(secured, {
        log: () => undefined,
        answer: (service) => {
          asked.push(service);
          return async () => 'none';
        },
      }),
    ).rejects.toThrow('The host closed the connection before it greeted this worker');
    // The answer is made for the first service, which fails the whole join, and nothing is left listening.
    expect(asked).toEqual(['db']);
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
