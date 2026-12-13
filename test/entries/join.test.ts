import { afterAll, describe, expect, it, vi } from 'vitest';
import { JOIN_SETTINGS } from '../../src/actions/join.js';
import { countLeft } from '../../src/endpoint.js';
import { actions, eachRun, job, runEntry } from '../helpers/actions.js';
import { startService } from '../helpers/service.js';

eachRun();

const db = await startService('db ready');
afterAll(() => db.close());

describe('the join entries', () => {
  it.each([
    [{ name: 'Bad Name' }, 'Input name must be lower case letters and digits joined by hyphens, not "Bad Name".'],
    [
      { services: 'db, Bad' },
      'The name of a service must be lower case letters and digits joined by hyphens, not "Bad".',
    ],
    [{ timeout: 'soon' }, 'Input timeout must be a whole number of at least 1, not "soon".'],
    [{ scope: 'Not Scope' }, 'The scope of a channel must be lower case words'],
  ])('fail the step with a full sentence on bad inputs %j, and start nothing', async (inputs, reason) => {
    const worker = job('join', inputs);
    await worker.main();
    expect(worker.failures).toHaveLength(1);
    expect(worker.failures[0]).toContain(reason);
    expect(worker.state).toEqual({});
    await worker.post();
    expect(worker.lines).toEqual(['The worker did not start, so there is nothing to close.']);
    expect(await countLeft('tunnel', actions.artifacts.client())).toBe(0);
  });

  it('fails when no host publishes, and still tells the host that it is done', async () => {
    const worker = job('join', { timeout: '1' });
    await worker.main();
    expect(worker.failures).toHaveLength(1);
    expect(worker.failures[0]).toMatch(/^.+\.$/);
    expect(worker.outputs).toEqual({});
    expect(worker.lines.some((line) => line.startsWith('Could not join the channel'))).toBe(true);
    expect(await countLeft('tunnel', actions.artifacts.client())).toBe(0);
    await worker.post();
    expect(worker.failures).toHaveLength(1);
    expect(await countLeft('tunnel', actions.artifacts.client())).toBe(1);
  });

  it('fails at once with the reason of a host that failed', async () => {
    actions.tunnelError = 'The tunnel service did not answer.';
    const host = job('host', { services: `db=${db.port}`, auth: 'none' });
    await host.main();
    const worker = job('join', { timeout: '30' });
    await worker.main();
    expect(worker.failures).toHaveLength(1);
    expect(worker.failures[0]).toContain('The tunnel service did not answer.');
  });

  it('joins the services that it names, and fails on one that the host does not share', async () => {
    const host = job('host', { services: `db=${db.port}`, auth: 'none' });
    await host.main();
    const unknown = job('join', { services: 'nope', timeout: '30' });
    await unknown.main();
    expect(unknown.failures).toEqual(['The host publishes no service "nope"; its services are db.']);

    const worker = job('join', { services: 'db', timeout: '30' });
    await worker.main();
    expect(worker.failures).toEqual([]);
    const ports = JSON.parse(worker.outputs.ports!) as Record<string, number>;
    expect(Object.keys(ports)).toEqual(['db']);
    expect(worker.outputs['port-db']).toBe(String(ports.db));
    await worker.post();
  });

  it('end the detached process with the reason when it is not given its settings', async () => {
    vi.stubEnv(JOIN_SETTINGS, undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await runEntry('join-serve');
      expect(process.exitCode).toBe(1);
      expect(error).toHaveBeenCalledOnce();
    } finally {
      process.exitCode = undefined;
    }
  });
});
