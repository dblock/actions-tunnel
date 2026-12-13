import { appendFileSync } from 'node:fs';
import { connect, type AddressInfo, type Server } from 'node:net';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { filesOf, isAlive, readState } from '../../src/detached.js';
import { countLeft } from '../../src/endpoint.js';
import { secretLines } from '../../src/key.js';
import { actions, eachRun, job, shown, type Job } from '../helpers/actions.js';
import { issuer } from '../helpers/issuer.js';
import { ServiceClient, startService } from '../helpers/service.js';

eachRun();

const db = await startService('db ready');
const cache = await startService('cache ready');
afterAll(() => Promise.all([db.close(), cache.close()]));

const services = `db=${db.port}, cache=${cache.port}`;
const local = (port: number) => ({ host: '127.0.0.1', port });
const ports = (worker: Job) => JSON.parse(worker.outputs.ports!) as Record<string, number>;

// Whether something listens at the address.
function listens(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, host);
    socket.once('connect', () => resolve(true));
    socket.once('error', () => resolve(false));
    socket.once('connect', () => socket.destroy());
  });
}

// Checks that both services answer through the worker's ports, each with its own banner.
async function check(worker: Job): Promise<void> {
  const found = ports(worker);
  expect(Object.keys(found)).toEqual(['db', 'cache']);
  expect(worker.outputs['port-db']).toBe(String(found.db));
  expect(worker.outputs['port-cache']).toBe(String(found.cache));
  for (const [name, banner] of [
    ['db', 'db ready'],
    ['cache', 'cache ready'],
  ] as const) {
    const client = await ServiceClient.open(local(found[name]!), 5_000, banner);
    expect(await client.ask(`hello ${name}`)).toBe(`echo: hello ${name}`);
    client.close();
  }
}

// Runs the post steps, the worker's first, and checks that the host and the worker closed everything.
async function finish(host: Job, worker: Job): Promise<void> {
  const [workerPort] = Object.values(ports(worker));
  await worker.post();
  await host.post();
  expect(host.failures).toEqual([]);
  expect(worker.failures).toEqual([]);
  expect(host.warnings).toEqual([]);
  expect(isAlive(Number(host.state.pid))).toBe(false);
  expect(await readState(filesOf('host', 'tunnel').state)).toBeUndefined();
  expect(await readState(filesOf('join', 'tunnel').state)).toBeUndefined();
  const [hostHost, hostPort] = host.outputs.address!.split(':');
  expect(await listens(hostHost!, Number(hostPort))).toBe(false);
  expect(await listens('127.0.0.1', workerPort!)).toBe(false);
}

describe('a host and a worker', () => {
  it('share two services with a key, and hide it line by line', async () => {
    const host = job('host', { services, workers: '1', auth: 'key', timeout: '30' });
    await host.main();
    expect(host.failures).toEqual([]);
    expect(host.outputs.address).toMatch(/^127\.0\.0\.1:\d+$/);
    expect(host.state).toMatchObject({ name: 'tunnel', workers: '1', timeout: '30' });
    expect(host.lines.slice(0, 2)).toEqual([
      `The host serves db, cache at ${host.outputs.address}.`,
      'Workers prove that they belong to this run with a key that the host saved in the Actions cache.',
    ]);
    // The events of the tunnel and the gate are one sentence each.
    expect(host.lines).toEqual(
      expect.arrayContaining([
        'The pinggy tunnel is starting.',
        'The pinggy tunnel is ready.',
        'Accepted a client.',
        'Opened a connection to db.',
      ]),
    );

    const worker = job('work', { timeout: '30' });
    await worker.main();
    expect(worker.failures).toEqual([]);
    await check(worker);

    // The key is in the cache, and each of its lines is a secret in both jobs and nowhere else.
    const [entry] = [...actions.cache.entries.values()];
    const lines = secretLines((JSON.parse(entry!) as { key: string }).key);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(host.secrets).toContain(line);
      expect(worker.secrets).toContain(line);
      expect(shown(host, worker)).not.toContain(line);
    }

    // The host waits for its worker, and stops after it is done.
    const posting = host.post();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(host.lines).toContain('Waiting up to 30 second(s) for 1 worker(s) to be done.');
    expect(host.lines).toContain('0 of 1 worker(s) are done with the channel.');
    expect(isAlive(Number(host.state.pid))).toBe(true);
    await worker.post();
    expect(await countLeft('tunnel', actions.artifacts.client())).toBe(1);
    await posting;
    expect(host.failures).toEqual([]);
    expect(host.warnings).toEqual([]);
    expect(host.lines).toContain('1 of 1 worker(s) are done with the channel.');
    expect(isAlive(Number(host.state.pid))).toBe(false);
    expect(await listens('127.0.0.1', Number(host.outputs.address!.split(':')[1]))).toBe(false);
    expect(await listens('127.0.0.1', ports(worker).db!)).toBe(false);
  });

  it('share two services with no auth, in the clear when encrypt is false', async () => {
    const host = job('host', { services, workers: '1', auth: 'none', encrypt: 'false', timeout: '30' });
    await host.main();
    const worker = job('work', { timeout: '30' });
    await worker.main();
    await check(worker);
    expect(host.secrets).toEqual([]);
    expect(worker.secrets).toEqual([]);
    expect(actions.cache.entries.size).toBe(0);
    await finish(host, worker);
  });

  describe('with OIDC', () => {
    let server: Server | undefined;
    afterEach(() => server?.close());

    async function tokens() {
      const run = { repository_id: '100', run_id: '200', run_attempt: '1' };
      server = await issuer(() => run);
      const { port } = server.address() as AddressInfo;
      vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_URL', `http://127.0.0.1:${port}/token?v=1`);
      vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'runtime');
    }

    it('shares two services with TLS, and hides the tokens', async () => {
      await tokens();
      const host = job('host', { services, workers: '1', auth: 'oidc', timeout: '30' });
      await host.main();
      expect(host.failures).toEqual([]);
      const worker = job('work', { timeout: '30' });
      await worker.main();
      expect(worker.failures).toEqual([]);
      await check(worker);
      expect(host.secrets.length).toBeGreaterThan(0);
      expect(worker.secrets.length).toBeGreaterThan(0);
      for (const secret of [...host.secrets, ...worker.secrets]) expect(shown(host, worker)).not.toContain(secret);
      expect(actions.cache.entries.size).toBe(0);
      await finish(host, worker);
    });

    it('warns in the log of the detached process that the traffic is not encrypted when encrypt is false', async () => {
      await tokens();
      const host = job('host', { services, workers: '1', auth: 'oidc', encrypt: 'false', timeout: '30' });
      await host.main();
      expect(host.lines).toContain("Warning: The service's traffic is not encrypted, since encrypt is false.");
      const worker = job('work', { timeout: '30' });
      await worker.main();
      await check(worker);
      await worker.post();
      await host.post();
      expect(host.failures).toEqual([]);
    });
  });

  it('prints what the detached process logs, hides the secrets that it names and does not run its commands', async () => {
    actions.logged = ['::add-mask::s3cret', '::warning::not a warning', 'a plain line'];
    const host = job('host', { services, auth: 'none', timeout: '30' });
    await host.main();
    expect(host.secrets).toContain('s3cret');
    expect(shown(host)).not.toContain('s3cret');
    expect(host.lines).toEqual(expect.arrayContaining([' ::warning::not a warning', 'a plain line']));
    expect(host.warnings).toEqual([]);

    // The post step prints only what came after the main step did.
    const before = host.lines.length;
    appendFileSync(filesOf('host', 'tunnel').log, '::add-mask::later\nlater line\n');
    await host.post();
    expect(host.secrets).toContain('later');
    expect(host.lines.slice(before)).toEqual(['later line', 'The pinggy tunnel is closed.']);
  });

  it('keep two hosts apart by name, and the post step of each stops its own', async () => {
    const first = job('host', { services: `db=${db.port}`, name: 'one', auth: 'none', timeout: '30' });
    const second = job('host', { services: `cache=${cache.port}`, name: 'two', auth: 'none', timeout: '30' });
    await first.main();
    await second.main();
    const worker = job('work', { name: 'two', timeout: '30' });
    await worker.main();
    expect(Object.keys(ports(worker))).toEqual(['cache']);
    await worker.post();
    await second.post();
    expect(isAlive(Number(second.state.pid))).toBe(false);
    expect(isAlive(Number(first.state.pid))).toBe(true);
    await first.post();
    expect(isAlive(Number(first.state.pid))).toBe(false);
  });
});
