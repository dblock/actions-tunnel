import { mkdtempSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as core from '@actions/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostMain, hostPost, hostServe, readHostInputs } from '../src/actions/host.js';
import { workMain, workPost, workServe, readWorkInputs } from '../src/actions/work.js';
import { replayLog, run } from '../src/actions/run.js';
import { filesOf, isAlive, readState, stopDetached } from '../src/detached.js';
import { countLeft } from '../src/endpoint.js';
import { actionEnv } from './helpers/action-env.js';
import { MemoryArtifacts } from './helpers/artifacts.js';

// The runner's logging commands are what the tests look at, so they print nothing.
vi.mock('@actions/core', async (original) => ({
  ...(await original<typeof import('@actions/core')>()),
  info: vi.fn(),
  warning: vi.fn(),
  setSecret: vi.fn(),
  setFailed: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const mock of [core.info, core.warning, core.setSecret, core.setFailed]) vi.mocked(mock).mockClear();
});

// A stand-in for the detached process, which writes the state that the real one does and ends when its stop file
// appears. It reads the settings from the environment variable that the main step sets, and writes them to the log.
function fakeServe(side: 'host' | 'work', state: object): string {
  const script = join(mkdtempSync(join(tmpdir(), 'actions-tunnel-fake-')), 'serve.cjs');
  const variable = side === 'host' ? 'ACTIONS_TUNNEL_HOST_SETTINGS' : 'ACTIONS_TUNNEL_WORK_SETTINGS';
  writeFileSync(
    script,
    `
    const fs = require('node:fs');
    const path = require('node:path');
    const settings = JSON.parse(process.env.${variable});
    const base = path.join(process.env.RUNNER_TEMP, 'actions-tunnel-${side === 'work' ? 'join' : side}-' + settings.name);
    console.log('settings ' + JSON.stringify(settings));
    console.log('::add-mask::hidden-secret');
    console.log('::set-output name=x::y');
    fs.writeFileSync(base + '.json', JSON.stringify({ pid: process.pid, ...${JSON.stringify(state)} }));
    setInterval(() => { if (fs.existsSync(base + '.stop')) process.exit(0); }, 20);
    `,
  );
  return script;
}

const hostInputs = { services: 'echo=7777, cache=6379', workers: '2', timeout: '1' };
const info = () => vi.mocked(core.info);

describe('the host action', () => {
  it('reads its inputs with their defaults', () => {
    actionEnv({ services: 'echo=7777' });
    expect(readHostInputs()).toEqual({
      name: 'tunnel',
      services: { echo: 7777 },
      auth: 'auto',
      encrypt: true,
      tunnel: 'pinggy',
      scope: 'actions-tunnel',
      allow: [],
      startTimeoutSeconds: 60,
      workers: undefined,
      timeoutSeconds: 300,
      holdMinutes: 0,
    });
    actionEnv({
      ...hostInputs,
      name: 'my-db',
      auth: 'key',
      encrypt: 'false',
      tunnel: 'bore://bore.example.com',
      scope: 'other',
      allow: 'DBlock, octocat',
      hold: '0',
      'start-timeout': '5',
    });
    expect(readHostInputs()).toMatchObject({
      name: 'my-db',
      auth: 'key',
      encrypt: false,
      tunnel: 'bore://bore.example.com',
      scope: 'other',
      allow: ['dblock', 'octocat'],
      startTimeoutSeconds: 5,
      workers: 2,
      timeoutSeconds: 1,
    });
  });

  it.each([
    [{ services: '' }, 'Input services must list name=port pairs'],
    [{ services: 'echo=7777', name: 'Bad Name' }, 'Input name must be lower case letters and digits joined by hyphens'],
    [{ services: 'echo=7777', workers: 'two' }, 'Input workers must be a whole number of at least 1, not "two".'],
    [{ services: 'echo=7777', timeout: '0' }, 'Input timeout must be a whole number of at least 1, not "0".'],
    [{ services: 'echo=7777', 'start-timeout': 'x' }, 'Input start-timeout must be a whole number'],
    [{ services: 'echo=7777', auth: 'maybe' }, 'Input auth must be auto, oidc, key or none, not "maybe".'],
    [{ services: 'echo=7777', encrypt: 'yes' }, 'Input encrypt must be true or false, not "yes".'],
    [{ services: 'echo=7777', tunnel: 'ngrok' }, 'Input tunnel must be a kind or kind://server'],
    [{ services: 'echo=7777', scope: 'Not Scope' }, 'The scope of a channel must be lower case words'],
  ])('fails on bad inputs %j before anything starts', async (inputs, reason) => {
    const env = actionEnv(inputs);
    await expect(hostMain('missing.mjs')).rejects.toThrow(reason);
    expect(env.states()).toEqual({});
  });

  it('starts the host, reports its address, waits for the workers and stops it', async () => {
    const env = actionEnv(hostInputs);
    const lines = info();
    const warning = vi.mocked(core.warning);
    const secret = vi.mocked(core.setSecret);
    await hostMain(fakeServe('host', { status: 'ready', endpoint: 'pinggy.example.com:4040' }));

    expect(env.outputs()).toEqual({ address: 'pinggy.example.com:4040' });
    const saved = env.states();
    expect(saved).toMatchObject({ name: 'tunnel', workers: '2', timeout: '1' });
    const pid = Number(saved.pid);
    expect(isAlive(pid)).toBe(true);
    // The settings reached the process, the secret that it asked to hide was hidden, and other commands were not run.
    expect(
      lines.mock.calls
        .flat()
        .some((line) => line.startsWith('settings {"name":"tunnel","services":{"echo":7777,"cache":6379}')),
    ).toBe(true);
    expect(secret).toHaveBeenCalledWith('hidden-secret');
    expect(lines.mock.calls.flat()).toContain(' ::set-output name=x::y');
    expect(lines.mock.calls.flat()).toContain('The host serves echo, cache at pinggy.example.com:4040.');

    // One worker of two is done when the timeout comes, and the host stops anyway.
    const artifacts = new MemoryArtifacts();
    await artifacts.uploadArtifact(`tunnel-left-1-a`, [], '');
    env.carryState();
    await hostPost(artifacts.client());
    expect(isAlive(pid)).toBe(false);
    expect(warning).toHaveBeenCalledWith('Only 1 of 2 worker(s) were done when the host stopped.');
    expect(await readState(filesOf('host', 'tunnel').state)).toBeUndefined();
  });

  it('does not wait for workers when it is not told how many', async () => {
    const env = actionEnv({ services: 'echo=7777' });
    info();
    await hostMain(fakeServe('host', { status: 'ready', endpoint: 'a.example.com:1' }));
    env.carryState();
    const pid = Number(env.states().pid);
    await hostPost();
    expect(isAlive(pid)).toBe(false);
    expect(env.states().workers).toBeUndefined();
  });

  it('warns when a free tunnel ends before the post step does', async () => {
    const env = actionEnv({ services: 'echo=7777', workers: '1', timeout: '3601' });
    info();
    const warning = vi.mocked(core.warning);
    await hostMain(fakeServe('host', { status: 'ready', endpoint: 'a.example.com:1' }));
    expect(warning).toHaveBeenCalledWith(
      'Free pinggy tunnels close after 60 minutes, so the workers lose the services if they run longer.',
    );
    await stopDetached(filesOf('host', 'tunnel'), Number(env.states().pid), 2_000);
  });

  it('fails with the reason when the host cannot start, and leaves nothing running', async () => {
    const env = actionEnv({ services: 'echo=7777' });
    const lines = info();
    await expect(
      hostMain(fakeServe('host', { status: 'failed', error: 'Nothing listens on port 7777 for the service "echo".' })),
    ).rejects.toThrow('Nothing listens on port 7777 for the service "echo".');
    expect(env.states()).toMatchObject({ logged: expect.any(String) });
    expect(env.states().pid).toBeUndefined();
    expect(lines).toHaveBeenCalled();
    const pid = (await readState(filesOf('host', 'tunnel').state))?.pid;
    await vi.waitFor(() => expect(isAlive(pid!)).toBe(false));

    // The post step has nothing to stop, and waits for no workers.
    env.carryState();
    await hostPost();
    expect(lines).toHaveBeenCalledWith('The host did not start, so there is nothing to stop.');
  });

  it('serves a failure into its state when it cannot open the channel', async () => {
    actionEnv({ services: 'echo=7777' });
    const logs = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const settings = { ...readHostInputs(), auth: 'key' as const };
    // Without the Actions cache, a key cannot be saved.
    await hostServe({ ACTIONS_TUNNEL_HOST_SETTINGS: JSON.stringify({ ...settings, startTimeoutSeconds: 1 }) });
    const state = await readState(filesOf('host', 'tunnel').state);
    expect(state).toMatchObject({ status: 'failed' });
    expect(logs.mock.calls.flat().some((line) => String(line).startsWith('The channel failed: '))).toBe(true);
  });
});

describe('the work action', () => {
  it('reads its inputs with their defaults', () => {
    actionEnv({});
    expect(readWorkInputs()).toEqual({
      name: 'tunnel',
      services: undefined,
      scope: 'actions-tunnel',
      timeoutSeconds: 120,
    });
    actionEnv({ name: 'my-db', services: 'echo, cache', scope: 'other', timeout: '30' });
    expect(readWorkInputs()).toEqual({
      name: 'my-db',
      services: ['echo', 'cache'],
      scope: 'other',
      timeoutSeconds: 30,
    });
  });

  it.each([
    [{ name: 'Bad Name' }, 'Input name must be lower case letters and digits joined by hyphens'],
    [{ services: 'Bad Name' }, 'The name of a service must be lower case letters'],
    [{ timeout: '-5' }, 'Input timeout must be a whole number of at least 1, not "-5".'],
    [{ scope: 'Not Scope' }, 'The scope of a channel must be lower case words'],
  ])('fails on bad inputs %j before anything starts', async (inputs, reason) => {
    const env = actionEnv(inputs);
    await expect(workMain('missing.mjs')).rejects.toThrow(reason);
    expect(env.states()).toEqual({});
  });

  it('joins, reports the local port of each service, and tells the host when it is done', async () => {
    const env = actionEnv({ name: 'my-db', timeout: '30' });
    info();
    await workMain(fakeServe('work', { status: 'ready', ports: { echo: 41234, 'my-cache': 41235 } }));
    expect(env.outputs()).toEqual({
      ports: '{"echo":41234,"my-cache":41235}',
      'port-echo': '41234',
      'port-my-cache': '41235',
    });
    const pid = Number(env.states().pid);
    expect(isAlive(pid)).toBe(true);

    const artifacts = new MemoryArtifacts();
    env.carryState();
    await workPost(artifacts.client());
    expect(isAlive(pid)).toBe(false);
    expect(await countLeft('my-db', artifacts.client())).toBe(1);
  });

  it('fails with the reason, and still tells the host that it is done, when it cannot join', async () => {
    const env = actionEnv({ name: 'my-db' });
    info();
    await expect(
      workMain(fakeServe('work', { status: 'failed', error: 'The host failed: Nothing listens on port 1.' })),
    ).rejects.toThrow('The host failed: Nothing listens on port 1.');
    expect(env.states()).toMatchObject({ name: 'my-db' });
    env.carryState();
    const artifacts = new MemoryArtifacts();
    await workPost(artifacts.client());
    expect(await countLeft('my-db', artifacts.client())).toBe(1);
  });

  it('still tells the host that it is done when its process stopped before it said anything', async () => {
    const env = actionEnv({ name: 'my-db' });
    info();
    const script = join(mkdtempSync(join(tmpdir(), 'actions-tunnel-fake-')), 'exit.cjs');
    writeFileSync(script, 'process.exit(0);');
    await expect(workMain(script)).rejects.toThrow('The process that serves the channel stopped before it was ready.');
    expect(env.states().pid).toBeUndefined();
    env.carryState();
    const artifacts = new MemoryArtifacts();
    await workPost(artifacts.client());
    expect(await countLeft('my-db', artifacts.client())).toBe(1);
  });

  it('tells the host nothing when it never started', async () => {
    actionEnv({});
    const lines = info();
    await workPost();
    expect(lines).toHaveBeenCalledWith('The worker did not start, so there is nothing to close.');
  });

  it('serves a failure into its state when the host never publishes', async () => {
    actionEnv({ timeout: '1' });
    const logs = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await workServe({
      ACTIONS_TUNNEL_WORK_SETTINGS: JSON.stringify({ ...readWorkInputs(), services: ['echo'] }),
    });
    const state = await readState(filesOf('join', 'tunnel').state);
    expect(state).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('The host did not publish tunnel-endpoint-1'),
    });
    expect(logs).toHaveBeenCalled();
  });
});

describe('run and replayLog', () => {
  it('fails the step with the reason of an error, and not otherwise', async () => {
    const failed = vi.mocked(core.setFailed);
    await run(async () => undefined);
    expect(failed).not.toHaveBeenCalled();
    await run(async () => {
      throw new Error('It broke.');
    });
    expect(failed).toHaveBeenCalledWith('It broke.');
  });

  it('prints what is new in a log, hides secrets, and prints other commands as text', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'actions-tunnel-log-'));
    const file = join(dir, 'serve.log');
    const lines = info();
    const secret = vi.mocked(core.setSecret);
    expect(await replayLog(join(dir, 'missing.log'))).toBe(0);
    writeFileSync(file, 'one\n::add-mask::s3cret\n\n::error::two\n');
    const first = await replayLog(file);
    writeFileSync(file, (await readFile(file, 'utf8')) + 'three\n');
    await replayLog(file, first);
    expect(lines.mock.calls.flat()).toEqual(['one', ' ::error::two', 'three']);
    expect(secret).toHaveBeenCalledOnce();
    expect(secret).toHaveBeenCalledWith('s3cret');
  });
});
