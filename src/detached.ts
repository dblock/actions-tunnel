import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// An action step ends when its process does, but a channel has to outlive the step that opens it. So the step starts the
// channel in a process of its own, detached from the step, with its output in a file. The step and the post step of the
// action talk to that process through three files in the runner's temporary directory: its state, which it writes when
// it is ready or has failed; its log; and a stop file, which the post step writes to ask it to close.

export interface State {
  status: 'starting' | 'ready' | 'failed';
  // The process that serves the channel, so that nobody waits for one that is gone.
  pid?: number;
  // What the step passes on: for a worker, the local port of each service that it joined; for a host, its public address
  // as host:port.
  ports?: Record<string, number>;
  endpoint?: string;
  error?: string;
}

export interface Files {
  state: string;
  log: string;
  stop: string;
  // Who is connected through the host's gate, which the process that serves the channel keeps for the post step.
  activity: string;
}

// The connections that a gate has let through to a service: how many there have been, how many are open, and when the
// last one ended.
export interface Activity {
  total: number;
  open: number;
  lastClosed?: number;
}

// The files of one side of a channel, which a name tells apart from other channels in the same job.
export function filesOf(side: 'host' | 'join', name: string, directory = process.env.RUNNER_TEMP ?? tmpdir()): Files {
  const base = join(directory, `actions-tunnel-${side}-${name}`);
  return { state: `${base}.json`, log: `${base}.log`, stop: `${base}.stop`, activity: `${base}.activity` };
}

// Writes the state in one step, so that a reader never sees half of it.
export async function writeState(file: string, state: State): Promise<void> {
  const partial = `${file}.partial`;
  await writeFile(partial, JSON.stringify(state));
  await rename(partial, file);
}

export async function readState(file: string): Promise<State | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as State;
  } catch {
    return undefined;
  }
}

// Writes the activity in one step, as the state is, and reads it, or nothing when there is none yet.
export async function writeActivity(file: string, activity: Activity): Promise<void> {
  const partial = `${file}.partial`;
  await writeFile(partial, JSON.stringify(activity));
  await rename(partial, file);
}

export async function readActivity(file: string): Promise<Activity | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as Activity;
  } catch {
    return undefined;
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // A process that exists but is not ours still counts as alive.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// Starts the entry as a process that outlives its parent, with its output appended to the log, and returns its pid.
export function spawnDetached(entry: string, env: NodeJS.ProcessEnv, logFile: string, args: string[] = []): number {
  const log = openSync(logFile, 'a');
  try {
    const child = spawn(process.execPath, [entry, ...args], {
      detached: true,
      stdio: ['ignore', log, log],
      env,
      windowsHide: true,
    });
    child.unref();
    if (child.pid === undefined) throw new Error('Could not start the process that serves the channel.');
    return child.pid;
  } finally {
    closeSync(log);
  }
}

// Waits until the process that serves the channel says that it is ready or has failed, and returns what it wrote. It
// stops waiting for a process that is gone, or that takes longer than the timeout.
export async function waitForState(file: string, pid: number, timeoutMs: number, pollMs = 200): Promise<State> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const state = await readState(file);
    if (state && state.status !== 'starting') return state;
    if (!isAlive(pid)) {
      // It may have written its state just before it exited.
      const last = await readState(file);
      if (last && last.status !== 'starting') return last;
      throw new Error('The process that serves the channel stopped before it was ready.');
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `The process that serves the channel was not ready within ${Math.round(timeoutMs / 1000)} second(s).`,
      );
    }
    await sleep(pollMs);
  }
}

// Waits until the stop file exists, which the post step writes.
export async function waitForStop(file: string, pollMs = 500): Promise<void> {
  for (;;) {
    if (
      await readFile(file).then(
        () => true,
        () => false,
      )
    )
      return;
    await sleep(pollMs);
  }
}

// Asks the process to close by writing its stop file, waits for it to exit, and ends it if it does not in time.
export async function stopDetached(files: Files, pid: number, graceMs = 10_000, pollMs = 100): Promise<void> {
  await writeFile(files.stop, '');
  const deadline = Date.now() + graceMs;
  while (isAlive(pid) && Date.now() < deadline) await sleep(pollMs);
  if (isAlive(pid)) {
    try {
      process.kill(pid);
    } catch {
      // It stopped in between.
    }
  }
}

// Removes the files of a side, which the next channel of the same name in this job would otherwise find.
export async function removeFiles(files: Files): Promise<void> {
  await Promise.all(Object.values(files).map((file) => rm(file, { force: true })));
}
