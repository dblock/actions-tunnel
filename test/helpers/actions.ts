import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as artifact from '@actions/artifact';
import { afterEach, beforeEach, vi } from 'vitest';
import { HOST_SETTINGS } from '../../src/actions/host.js';
import { WORK_SETTINGS } from '../../src/actions/work.js';
import { filesOf } from '../../src/detached.js';
import { MemoryArtifacts } from './artifacts.js';
import { MemoryCache } from './memory-cache.js';

// Runs the entry points of the host and work actions in this process, as their bundles run them. Only what GitHub
// Actions and the tunnel services provide is replaced: the inputs, logs, outputs, secrets and saved state of each job,
// the run's artifacts and cache, and the tunnel, which here is the local port itself. The detached process that serves
// the channel runs in this process too, with a small real process that stands for its pid.

const PID = process.pid;

// What a job read and wrote through @actions/core, across its main and post steps.
export interface Job {
  inputs: Record<string, string>;
  lines: string[];
  warnings: string[];
  failures: string[];
  outputs: Record<string, string>;
  secrets: string[];
  // What the main step saved for the post step.
  state: Record<string, string>;
  main(): Promise<Job>;
  post(): Promise<Job>;
}

type Action = 'host' | 'work';

// What stands in for GitHub Actions and the tunnel services in a test.
export const actions = {
  // The run's artifacts.
  artifacts: new MemoryArtifacts(),
  // The run's cache, for every job's workspace, which is one directory.
  cache: new MemoryCache(''),
  cacheAvailable: true,
  // Why no tunnel opens, if none does.
  tunnelError: undefined as string | undefined,
  // The runner's temporary directory and workspace, which every job shares.
  dir: '',
  // Lines that the detached process writes to its log before it starts, such as workflow commands.
  logged: [] as string[],
};

// The log that the detached process in this context writes to. Its output is a file, as it is for the real process.
const processLog = new AsyncLocalStorage<string>();

// What a detached process that runs here has started, so that a test can end it.
const serving: { stop: string; pid: number; finished: Promise<void> }[] = [];

// The @actions/core of one job. In the detached process, hiding a secret prints the command that asks the runner to,
// which the steps replay from the log.
function core(job: Job) {
  return {
    getInput: (name: string, options?: { required?: boolean }) => {
      const value = job.inputs[name] ?? '';
      if (options?.required && value === '') throw new Error(`Input required and not supplied: ${name}`);
      return value.trim();
    },
    getState: (name: string) => job.state[name] ?? '',
    saveState: (name: string, value: string) => void (job.state[name] = value),
    info: (line: string) => void job.lines.push(line),
    warning: (line: string) => void job.warnings.push(line),
    setFailed: (line: string) => void job.failures.push(line),
    setOutput: (name: string, value: string) => void (job.outputs[name] = value),
    setSecret: (secret: string) => {
      const log = processLog.getStore();
      if (log === undefined) job.secrets.push(secret);
      else appendFileSync(log, `::add-mask::${secret}\n`);
    },
    // Asks the token service that the job names, as the toolkit does, and hides what it gets.
    getIDToken: async (forAudience: string) => {
      const url = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL!);
      url.searchParams.set('audience', forAudience);
      const answer = await fetch(url, {
        headers: { Authorization: `Bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
      });
      const { value } = (await answer.json()) as { value: string };
      core(job).setSecret(value);
      return value;
    },
  };
}

// The run's artifacts, in place of the ones that GitHub keeps.
const artifactModule = {
  ...artifact,
  DefaultArtifactClient: class {
    constructor() {
      return actions.artifacts;
    }
  },
};

// The run's cache, which the workspace of every job shares.
const cacheModule = {
  isFeatureAvailable: () => actions.cacheAvailable,
  restoreCache: (paths: string[], key: string) => actions.cache.restore(paths, key),
  saveCache: (paths: string[], key: string) => actions.cache.save(paths, key),
};

// A tunnel that needs no service: its public address is the local port.
const open = (port: number) =>
  actions.tunnelError === undefined
    ? Promise.resolve({ host: '127.0.0.1', port, stop: () => undefined })
    : Promise.reject(new Error(actions.tunnelError));

// The defaults of an action's inputs, as GitHub gives them to it, read from its manifest.
function defaults(action: Action): Record<string, string> {
  const lines = readFileSync(`${action}/action.yml`, 'utf8').split('\n');
  const start = lines.indexOf('inputs:');
  const end = lines.findIndex((line, index) => index > start && /^\S/.test(line));
  const result: Record<string, string> = {};
  let name = '';
  for (const line of lines.slice(start + 1, end)) {
    name = /^ {2}([a-z][a-z-]*):$/.exec(line)?.[1] ?? name;
    const value = /^ {4}default: (.*)$/.exec(line)?.[1];
    if (value !== undefined) result[name] = value.replace(/^'(.*)'$/, '$1');
  }
  return result;
}

// The entries, which load as the bundles do.
type Entry = Promise<{ finished: Promise<void> }>;
const ENTRIES: Record<`${Action}-${'main' | 'post' | 'serve'}`, () => Entry> = {
  'host-main': () => import('../../src/entries/host-main.js'),
  'host-post': () => import('../../src/entries/host-post.js'),
  'host-serve': () => import('../../src/entries/host-serve.js'),
  'work-main': () => import('../../src/entries/work-main.js'),
  'work-post': () => import('../../src/entries/work-post.js'),
  'work-serve': () => import('../../src/entries/work-serve.js'),
};

// What each action's step starts, which the entry names in the bundle, and the variable that carries its settings.
const SETTINGS = { host: HOST_SETTINGS, work: WORK_SETTINGS };

// Starts the detached process of an action in this process: a small process that ends when the serve function does has
// its pid, and the serve entry runs here, with the settings that the step gave it and its output in the log file.
function spawnHere(original: typeof import('../../src/detached.js')) {
  return (_entry: string, env: NodeJS.ProcessEnv, logFile: string) => {
    const action: Action = env[WORK_SETTINGS] === undefined ? 'host' : 'work';
    const settings = env[SETTINGS[action]]!;
    const stop = filesOf(action === 'work' ? 'join' : 'host', (JSON.parse(settings) as { name: string }).name).stop;
    const done = `${stop}.done`;
    const pid = original.spawnDetached(join(actions.dir, 'watch.cjs'), process.env, logFile, [done]);
    appendFileSync(logFile, actions.logged.map((line) => `${line}\n`).join(''));
    vi.stubEnv(SETTINGS[action], settings);
    // The serve function takes the pid of this process unless it is given one, which here is the small process.
    Object.defineProperty(process, 'pid', { value: pid, configurable: true });
    const imported = processLog.run(logFile, ENTRIES[`${action}-serve`]);
    // The entry has read the pid by the time it is imported.
    const finished = imported.then((entry) => {
      Object.defineProperty(process, 'pid', { value: PID, configurable: true });
      return entry.finished;
    });
    // The small process ends when the serve function does, as the real one does.
    void finished.finally(() => writeFileSync(done, ''));
    serving.push({ stop, pid, finished });
    return pid;
  };
}

// Loads an entry as the runner or the detached process does, with the stand-ins in place, and waits for it to finish.
// Each load is afresh, with an @actions/core of its own, as each step runs its own bundle.
export async function runEntry(name: keyof typeof ENTRIES, one: Job = job('host')): Promise<void> {
  vi.resetModules();
  vi.doMock('@actions/core', () => core(one));
  vi.doMock('@actions/artifact', () => artifactModule);
  vi.doMock('@actions/cache', () => cacheModule);
  vi.doMock('../../src/detached.js', async (original) => {
    const actual = await original<typeof import('../../src/detached.js')>();
    return { ...actual, spawnDetached: spawnHere(actual) };
  });
  // The tunnels go nowhere: the kinds open the local port instead.
  const { TUNNELS } = await import('../../src/tunnels/index.js');
  for (const kind of Object.values(TUNNELS)) kind.open = open;
  await (
    await ENTRIES[name]()
  ).finished;
}

// A job of the run that uses an action, with the inputs that its manifest defaults to unless given others.
export function job(action: Action, inputs: Record<string, string> = {}): Job {
  const result: Job = {
    inputs: { ...defaults(action), ...inputs },
    lines: [],
    warnings: [],
    failures: [],
    outputs: {},
    secrets: [],
    state: {},
    main: () => runEntry(`${action}-main`, result).then(() => result),
    post: () => runEntry(`${action}-post`, result).then(() => result),
  };
  return result;
}

// Everything that a job printed or published, which no secret may appear in.
export const shown = (...jobs: Job[]): string =>
  jobs.flatMap((one) => [...one.lines, ...one.warnings, ...one.failures, ...Object.values(one.outputs)]).join('\n');

// Gives each test a run of its own: a workspace, artifacts, a cache, and no OIDC tokens. A process that a test left
// serving is told to stop.
export function eachRun(): void {
  beforeEach(async () => {
    const dir = (actions.dir = await mkdtemp(join(tmpdir(), 'actions-tunnel-entries-')));
    writeFileSync(
      join(dir, 'watch.cjs'),
      `const fs = require('node:fs'); setInterval(() => { if (fs.existsSync(process.argv[2])) process.exit(0); }, 20);`,
    );
    actions.artifacts = new MemoryArtifacts();
    actions.cache = new MemoryCache(dir);
    actions.cacheAvailable = true;
    actions.tunnelError = undefined;
    actions.logged = [];
    vi.stubEnv('GITHUB_WORKSPACE', dir);
    vi.stubEnv('RUNNER_TEMP', dir);
    vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_URL', '');
    vi.stubEnv('ACTIONS_ID_TOKEN_REQUEST_TOKEN', '');
    // What the detached process prints goes to its log file, and is otherwise left to the console.
    const print = console.log.bind(console);
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      const log = processLog.getStore();
      if (log === undefined) print(...args);
      else appendFileSync(log, `${args.join(' ')}\n`);
    });
  });

  afterEach(async () => {
    for (const { stop, pid, finished } of serving.splice(0)) {
      await writeFile(stop, '');
      await finished.catch(() => undefined);
      try {
        process.kill(pid);
      } catch {
        // It already stopped.
      }
    }
    vi.doUnmock('@actions/core');
    vi.doUnmock('@actions/artifact');
    vi.doUnmock('@actions/cache');
    vi.doUnmock('../../src/detached.js');
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
}
