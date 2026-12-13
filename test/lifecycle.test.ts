import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { filesOf, isAlive, readState, spawnDetached, stopDetached, type Files } from '../src/detached.js';
import { countLeft, publishRelease } from '../src/endpoint.js';
import { finishHost, serveHost, startHost, waitForService, type ServeHostOptions } from '../src/host.js';
import { finishJoin, serveJoin, startJoin, type ServeJoinOptions } from '../src/join.js';
import type { TunnelKind } from '../src/tunnels/index.js';
import { MemoryArtifacts } from './helpers/artifacts.js';
import { MemoryCache } from './helpers/memory-cache.js';
import { BANNER, ServiceClient, startService } from './helpers/service.js';

const directory = () => mkdtempSync(join(tmpdir(), 'actions-tunnel-lifecycle-'));
const served: Promise<void>[] = [];
const pids: number[] = [];
// Asks the processes that a test left serving to stop, as the post step would.
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.allSettled(stops.splice(0).map((stop) => stop()));
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid);
    } catch {
      // It already stopped.
    }
  }
  await Promise.allSettled(served.splice(0));
});

// Two services that tell themselves apart by their banners.
const db = await startService();
const cache = await startService('cache ready');
afterAll(() => Promise.all([db.close(), cache.close()]));

// A port that nothing listens on.
async function freePort(): Promise<number> {
  const service = await startService();
  const { port } = service;
  await service.close();
  return port;
}

const loopback: TunnelKind = {
  name: 'loopback',
  server: 'localhost',
  open: async (port) => ({ host: '127.0.0.1', port, stop: () => undefined }),
};

// Stands in for the detached process: the serving function runs here, and a real process that ends when the stop file
// appears gives it the pid that the step watches, as the detached process would.
function spawnHere(serve: (pid: number) => Promise<void>, files: Files): typeof spawnDetached {
  return (_entry, _env, logFile) => {
    const script = join(directory(), 'watch.cjs');
    writeFileSync(
      script,
      `const fs = require('node:fs'); const t = setInterval(() => { if (fs.existsSync(${JSON.stringify(files.stop)})) process.exit(0); }, 20);`,
    );
    const pid = spawnDetached(script, process.env, logFile);
    pids.push(pid);
    stops.push(() => stopDetached(files, pid, 1_000, 20));
    served.push(serve(pid));
    return pid;
  };
}

function hosting(overrides: Partial<ServeHostOptions> = {}) {
  const dir = directory();
  const files = filesOf('host', 'share', dir);
  const logs: string[] = [];
  const hidden: string[] = [];
  const artifacts = new MemoryArtifacts();
  const options: Omit<ServeHostOptions, 'pid'> = {
    name: 'share',
    files,
    services: { db: db.port, cache: cache.port },
    auth: 'key',
    encrypt: true,
    tunnel: { kind: loopback, server: 'localhost' },
    keyCache: new MemoryCache(dir),
    cacheAvailable: true,
    log: (line) => logs.push(line),
    warn: (line) => logs.push(line),
    hide: (secret) => hidden.push(secret),
    env: {},
    workspace: dir,
    artifacts: artifacts.client(),
    ...overrides,
  };
  const start = (startTimeoutMs = 10_000) =>
    startHost({
      entry: 'unused',
      env: {},
      files,
      startTimeoutMs,
      spawn: spawnHere((pid) => serveHost({ ...options, pid }), files),
    });
  return { files, logs, hidden, artifacts, options, start, cache: options.keyCache as MemoryCache };
}

function joining(host: ReturnType<typeof hosting>, overrides: Partial<ServeJoinOptions> = {}) {
  const dir = directory();
  const files = filesOf('join', 'share', dir);
  const logs: string[] = [];
  const hidden: string[] = [];
  const options: Omit<ServeJoinOptions, 'pid'> = {
    name: 'share',
    files,
    keyCache: Object.assign(new MemoryCache(dir), { entries: host.cache.entries }),
    log: (line) => logs.push(line),
    hide: (secret) => hidden.push(secret),
    workspace: dir,
    artifacts: host.artifacts.client(),
    discoverTimeoutMs: 5_000,
    intervalMs: 10,
    ...overrides,
  };
  const start = (startTimeoutMs = 10_000) =>
    startJoin({
      entry: 'unused',
      env: {},
      files,
      startTimeoutMs,
      spawn: spawnHere((pid) => serveJoin({ ...options, pid }), files),
    });
  return { files, logs, hidden, options, start };
}

const local = (port: number) => ({ host: '127.0.0.1', port });

describe('waitForService', () => {
  it('returns once something listens, and fails with the service and the port when nothing does', async () => {
    await expect(waitForService('db', db.port, 1_000)).resolves.toBeUndefined();
    const closed = await freePort();
    await expect(waitForService('db', closed, 200, 20)).rejects.toThrow(
      `Nothing listens on port ${closed} for the service "db"; start the service before the channel, which waits 0 second(s) for it.`,
    );
  });
});

describe('a host and its workers', () => {
  it('share two services in key mode, and the channel closes once the workers are done', async () => {
    const host = hosting();
    const started = await host.start();
    expect(started.state).toMatchObject({ status: 'ready', pid: started.pid });
    expect(started.state.endpoint).toMatch(/^127\.0\.0\.1:\d+$/);
    expect(host.hidden.length).toBeGreaterThan(0);

    const [first, second] = [joining(host), joining(host)];
    const [one, two] = [await first.start(), await second.start()];
    expect(Object.keys(one.ports)).toEqual(['db', 'cache']);
    expect(one.ports.db).not.toBe(two.ports.db);
    expect(first.hidden.length).toBeGreaterThan(0);

    // Each worker reaches each service through its own local ports, and the services answer apart.
    for (const ports of [one.ports, two.ports]) {
      const fromDb = await ServiceClient.open(local(ports.db!), 5_000, BANNER);
      const fromCache = await ServiceClient.open(local(ports.cache!), 5_000, 'cache ready');
      try {
        expect(await fromDb.ask('hello')).toBe('echo: hello');
        expect(await fromCache.ask('there')).toBe('echo: there');
      } finally {
        fromDb.close();
        fromCache.close();
      }
    }

    const lines: string[] = [];
    await finishJoin({ name: 'share', files: first.files, pid: one.pid, artifacts: host.artifacts.client() });
    expect(isAlive(one.pid)).toBe(false);
    expect(await countLeft('share', host.artifacts.client())).toBe(1);
    await finishJoin({ name: 'share', files: second.files, pid: two.pid, artifacts: host.artifacts.client() });

    const left = await finishHost({
      name: 'share',
      files: host.files,
      pid: started.pid,
      workers: 2,
      timeoutMs: 5_000,
      intervalMs: 10,
      log: (line) => lines.push(line),
      artifacts: host.artifacts.client(),
    });
    expect(left).toBe(2);
    expect(isAlive(started.pid)).toBe(false);
    await Promise.all(served);
    expect(lines.at(-1)).toBe('2 of 2 worker(s) are done with the channel.');
  });

  it('let a worker join only some of the services', async () => {
    const host = hosting();
    await host.start();
    const worker = joining(host, { services: ['cache'] });
    const { ports } = await worker.start();
    expect(Object.keys(ports)).toEqual(['cache']);
  });

  it('close at once when the host expects no number of workers', async () => {
    const host = hosting();
    const started = await host.start();
    await expect(
      finishHost({ name: 'share', files: host.files, pid: started.pid, log: () => undefined }),
    ).resolves.toBeUndefined();
    expect(isAlive(started.pid)).toBe(false);
    await Promise.all(served);
  });

  it('keep serving after the workers are done, for as long as the hold lasts, until a job releases the host', async () => {
    const host = hosting();
    const started = await host.start();
    const worker = joining(host);
    const joined = await worker.start();
    await finishJoin({ name: 'share', files: worker.files, pid: joined.pid, artifacts: host.artifacts.client() });
    const late = joining(host);
    const lines: string[] = [];
    let done = false;
    const finished = finishHost({
      name: 'share',
      files: host.files,
      pid: started.pid,
      workers: 1,
      timeoutMs: 5_000,
      holdMs: 600_000,
      intervalMs: 10,
      log: (line) => lines.push(line),
      artifacts: host.artifacts.client(),
    }).then((left) => {
      done = true;
      return left;
    });
    // Someone joins after the job's steps are done, which is what a person who connects to a failed run does.
    const connected = await late.start();
    const client = await ServiceClient.open(local(connected.ports.db!), 5_000, BANNER);
    try {
      expect(await client.ask('still here')).toBe('echo: still here');
    } finally {
      client.close();
    }
    expect(done).toBe(false);
    expect(isAlive(started.pid)).toBe(true);
    await publishRelease('share', host.artifacts.client());
    await expect(finished).resolves.toBe(1);
    expect(isAlive(started.pid)).toBe(false);
    expect(lines).toContain('1 of 1 worker(s) are done with the channel.');
    expect(lines).toContain('The host holds the services open for 10 more minute(s).');
    expect(lines.at(-1)).toBe('The host was released, so it stops holding the services open.');
    await finishJoin({ name: 'share', files: late.files, pid: connected.pid, artifacts: host.artifacts.client() });
  });

  it('hold a host that expects no workers until the hold is over', async () => {
    const host = hosting();
    const started = await host.start();
    const lines: string[] = [];
    await finishHost({
      name: 'share',
      files: host.files,
      pid: started.pid,
      holdMs: 50,
      intervalMs: 10,
      log: (line) => lines.push(line),
      artifacts: host.artifacts.client(),
    });
    expect(lines).toEqual([
      'The host holds the services open for 1 more minute(s).',
      'The time to hold the services open is over.',
    ]);
    expect(isAlive(started.pid)).toBe(false);
  });

  it('give up on workers that never finish, and say how many did', async () => {
    const host = hosting();
    const started = await host.start();
    const lines: string[] = [];
    const left = await finishHost({
      name: 'share',
      files: host.files,
      pid: started.pid,
      workers: 3,
      timeoutMs: 80,
      intervalMs: 10,
      log: (line) => lines.push(line),
      artifacts: host.artifacts.client(),
    });
    expect(left).toBe(0);
    expect(lines).toEqual(['0 of 3 worker(s) are done with the channel.']);
    expect(isAlive(started.pid)).toBe(false);
  });

  it('fail at once, with the service and the port, when nothing listens where the host was told to look', async () => {
    const closed = await freePort();
    const host = hosting({ services: { db: db.port, cache: closed }, serviceTimeoutMs: 100 });
    await expect(host.start()).rejects.toThrow(`Nothing listens on port ${closed} for the service "cache";`);
    expect(await readState(host.files.state)).toMatchObject({ status: 'failed' });
    expect(host.logs.some((line) => line.startsWith('The channel failed: Nothing listens'))).toBe(true);

    // A worker that joins hears why instead of waiting for an address.
    await expect(joining(host).start()).rejects.toThrow(
      `The host failed: Nothing listens on port ${closed} for the service "cache";`,
    );
  });

  it('fail with the reason when the run cannot be gated as asked', async () => {
    const host = hosting({ encrypt: false });
    await expect(host.start()).rejects.toThrow('Workers prove themselves with a certificate when auth is key');
  });

  it('fail with the reason when auth is oidc and the job has no token', async () => {
    const host = hosting({ auth: 'oidc' });
    await expect(host.start()).rejects.toThrow('id-token');
  });

  it('fail to join when the host never publishes', async () => {
    const host = hosting();
    const worker = joining(host, { discoverTimeoutMs: 80 });
    await expect(worker.start()).rejects.toThrow('The host did not publish share-endpoint-1 within 0 second(s)');
    expect(worker.logs.at(-1)).toMatch(/^Could not join the channel: The host did not publish/);
  });

  it('fail to join a service that the host does not publish', async () => {
    const host = hosting();
    await host.start();
    const worker = joining(host, { services: ['mongo'] });
    await expect(worker.start()).rejects.toThrow('The host publishes no service "mongo"; its services are db, cache.');
  });

  it('say that a process failed even when it gave no reason', async () => {
    const dir = directory();
    const quiet = (side: 'host' | 'join') => {
      const files = filesOf(side, 'quiet', dir);
      const script = join(dir, `${side}.cjs`);
      writeFileSync(
        script,
        `require('node:fs').writeFileSync(${JSON.stringify(files.state)}, JSON.stringify({ status: 'failed' }));`,
      );
      return { files, entry: script };
    };
    const hostSide = quiet('host');
    await expect(startHost({ ...hostSide, env: {}, startTimeoutMs: 5_000 })).rejects.toThrow('The channel failed.');
    const joinSide = quiet('join');
    await expect(startJoin({ ...joinSide, env: {}, startTimeoutMs: 5_000 })).rejects.toThrow(
      'Could not join the channel.',
    );
  });
});
