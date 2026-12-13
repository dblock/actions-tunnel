import { afterAll, describe, expect, it, vi } from 'vitest';
import { HOST_SETTINGS } from '../../src/actions/host.js';
import { publishRelease } from '../../src/endpoint.js';
import { eachRun, job, runEntry, actions } from '../helpers/actions.js';
import { startService } from '../helpers/service.js';

eachRun();

const db = await startService('db ready');
afterAll(() => db.close());

describe('the host entries', () => {
  it('start with the defaults of the manifest, and do not wait for workers that they are not told of', async () => {
    const host = job('host', { services: `db=${db.port}`, auth: 'none' });
    await host.main();
    expect(host.failures).toEqual([]);
    expect(host.inputs).toMatchObject({
      name: 'tunnel',
      encrypt: 'true',
      tunnel: 'pinggy',
      scope: 'actions-tunnel',
      timeout: '3600',
      'start-timeout': '60',
    });
    expect(host.outputs.address).toMatch(/^127\.0\.0\.1:\d+$/);
    expect(host.state).toMatchObject({ name: 'tunnel', timeout: '3600' });
    expect(host.state.workers).toBeUndefined();
    expect(host.lines).toContain(`The host serves db at ${host.outputs.address}.`);

    await host.post();
    expect(host.failures).toEqual([]);
    expect(host.warnings).toEqual([]);
    expect(host.lines.some((line) => line.startsWith('Waiting up to'))).toBe(false);
  });

  it('warn when a free tunnel closes before the workers are due', async () => {
    const host = job('host', { services: `db=${db.port}`, auth: 'none', workers: '1', timeout: '7200' });
    await host.main();
    expect(host.warnings).toEqual([
      'Free pinggy tunnels close after 60 minutes, so the workers lose the services if they run longer.',
    ]);
  });

  it.each([
    [{ services: '' }, 'Input services must list name=port pairs, such as db=5432, cache=6379; it is empty.'],
    [
      { services: 'db' },
      'Input services must list name=port pairs, such as db=5432, cache=6379; "db" is not a name=port pair.',
    ],
    [
      { services: 'db=1', name: 'Bad Name' },
      'Input name must be lower case letters and digits joined by hyphens, not "Bad Name".',
    ],
    [{ services: 'db=1', workers: 'two' }, 'Input workers must be a whole number of at least 1, not "two".'],
    [{ services: 'db=1', timeout: '0' }, 'Input timeout must be a whole number of at least 1, not "0".'],
  ])('fail the step with a full sentence on bad inputs %j, and start nothing', async (inputs, reason) => {
    const host = job('host', { auth: 'none', ...inputs });
    await host.main();
    expect(host.failures).toEqual([reason]);
    expect(host.state).toEqual({});
    await host.post();
    expect(host.lines).toEqual(['The host did not start, so there is nothing to stop.']);
  });

  it('fails the step with the reason when no tunnel opens, and has nothing to stop', async () => {
    actions.tunnelError = 'The tunnel service did not answer.';
    const host = job('host', { services: `db=${db.port}`, auth: 'none' });
    await host.main();
    expect(host.failures).toEqual(['The tunnel service did not answer.']);
    expect(host.lines).toContain('The channel failed: The tunnel service did not answer.');
    expect(host.outputs).toEqual({});
    await host.post();
    expect(host.failures).toHaveLength(1);
  });

  it('fails the step when a service never listens', async () => {
    const closed = await startService();
    const { port } = closed;
    await closed.close();
    const host = job('host', { services: `db=${port}`, auth: 'none', 'start-timeout': '1' });
    await host.main();
    expect(host.failures).toEqual([
      `Nothing listens on port ${port} for the service "db"; start the service before the channel, which waits 1 second(s) for it.`,
    ]);
  });

  it('fails the step when the job can prove itself neither with OIDC nor with a key', async () => {
    const auto = job('host', { services: `db=${db.port}` });
    await auto.main();
    expect(auto.failures).toEqual([
      'The host cannot get an OIDC token, so it runs nothing rather than leave the service open; give the host and worker jobs the id-token: write permission, or set auth to key or none.',
    ]);
    actions.cacheAvailable = false;
    const key = job('host', { services: `db=${db.port}`, auth: 'key' });
    await key.main();
    expect(key.failures).toEqual([
      'This runner has no Actions cache to keep a key in, and auth is key, so the host runs nothing rather than leave the service open; set auth to auto, oidc or none.',
    ]);
  });

  it('lets the logins in allow connect with their ssh keys, and publishes them', async () => {
    const host = job('host', { services: `db=${db.port}`, auth: 'key', allow: 'DBlock, octocat' });
    await host.main();
    expect(host.failures).toEqual([]);
    const published = JSON.parse([...actions.artifacts.artifacts.get('tunnel-endpoint-1')!.files.values()][0]!) as {
      allow: string[];
      auth: string;
    };
    expect(published).toMatchObject({ auth: 'key', allow: ['dblock', 'octocat'] });
    await host.post();
  });

  it('holds the services open in the post step until a job releases the host, and says so', async () => {
    const host = job('host', { services: `db=${db.port}`, auth: 'none', hold: '5' });
    await host.main();
    expect(host.state.hold).toBe('5');
    await publishRelease('tunnel', actions.artifacts.client());
    await host.post();
    expect(host.failures).toEqual([]);
    expect(host.lines).toContain('The host holds the services open for 5 more minute(s).');
    expect(host.lines).toContain('The host was released, so it stops holding the services open.');
  });

  it.each([
    [{ hold: '61' }, 'Input hold must be a whole number of minutes from 0 to 60, not "61".'],
    [{ hold: 'long' }, 'Input hold must be a whole number of minutes from 0 to 60, not "long".'],
    [
      { hold: '2', timeout: '60' },
      'Input hold must not be longer than timeout, which is 60 second(s), and 2 minute(s) are longer.',
    ],
  ])('fails the step on a hold that is not allowed %j, and starts nothing', async (inputs, reason) => {
    const host = job('host', { services: `db=${db.port}`, auth: 'none', ...inputs });
    await host.main();
    expect(host.failures).toEqual([reason]);
    expect(host.state).toEqual({});
  });

  it('fails the step when allow does not go with TLS, and on a login that is not one', async () => {
    const plain = job('host', { services: `db=${db.port}`, auth: 'none', allow: 'dblock' });
    await plain.main();
    expect(plain.failures).toEqual([expect.stringContaining('which takes TLS, so the host runs nothing')]);
    const bad = job('host', { services: `db=${db.port}`, auth: 'none', allow: 'a b' });
    await bad.main();
    expect(bad.failures).toEqual([
      'Input allow must list GitHub logins separated by commas or new lines, such as dblock, octocat; "a b" is not a login.',
    ]);
  });

  it('stops after the timeout when fewer workers than expected are done, and says so', async () => {
    const host = job('host', { services: `db=${db.port}`, auth: 'none', workers: '2', timeout: '1' });
    await host.main();
    await host.post();
    expect(host.lines).toContain('Waiting up to 1 second(s) for 2 worker(s) to be done.');
    expect(host.warnings).toEqual(['Only 0 of 2 worker(s) were done when the host stopped.']);
    expect(host.failures).toEqual([]);
  });

  it('end the detached process with the reason when it is not given its settings', async () => {
    vi.stubEnv(HOST_SETTINGS, undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await runEntry('host-serve');
      expect(process.exitCode).toBe(1);
      expect(error).toHaveBeenCalledOnce();
    } finally {
      process.exitCode = undefined;
    }
  });
});
