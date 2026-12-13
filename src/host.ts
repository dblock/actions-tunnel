import { connect } from 'node:net';
import type { ArtifactClient } from '@actions/artifact';
import { message, sleep } from './client.js';
import type { TunnelEvent } from './events.js';
import { hostChannel, type HostOptions } from './channel.js';
import {
  readActivity,
  removeFiles,
  spawnDetached,
  stopDetached,
  waitForState,
  waitForStop,
  writeActivity,
  writeState,
  type Activity,
  type Files,
  type State,
} from './detached.js';
import { holdOpen, publishFailure, waitForLeft } from './endpoint.js';

// A channel that a workflow's host job keeps open for the rest of the job, in three parts that an action calls:
// serveHost runs in the process that startHost starts detached, and finishHost, in the post step, waits for the workers
// and closes it. They talk through the files of detached.ts.

export interface ServeHostOptions extends Omit<HostOptions, 'id' | 'time' | 'tunnelTimeoutMs'> {
  // The name that workers find the channel by.
  name: string;
  files: Files;
  // How long the services have to start listening on their ports.
  serviceTimeoutMs?: number;
  // The pid to record in the state, which is this process unless something else runs it.
  pid?: number;
  // How often to write who is connected for the post step, when it changed.
  activityMs?: number;
}

// Counts the connections that the gate lets through, for the post step that holds the host open.
export function trackActivity(now: () => number = Date.now) {
  const activity: Activity = { total: 0, open: 0 };
  let changed = false;
  return {
    onEvent(event: TunnelEvent): void {
      if (event.type !== 'connection') return;
      if (event.state === 'open') {
        activity.total += 1;
        activity.open += 1;
      } else {
        activity.open -= 1;
        activity.lastClosed = now();
      }
      changed = true;
    },
    // What changed since the last time that it was taken, or nothing.
    take(): Activity | undefined {
      if (!changed) return undefined;
      changed = false;
      return { ...activity };
    },
  };
}

// Waits until something accepts connections on the port of a service, so that a service that is still starting is not
// mistaken for one that is not there.
export async function waitForService(name: string, port: number, timeoutMs: number, intervalMs = 250): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const open = await new Promise<boolean>((resolve) => {
      const socket = connect(port, '127.0.0.1');
      socket.once('connect', () => resolve(true));
      socket.once('error', () => resolve(false));
      socket.on('connect', () => socket.destroy());
      socket.on('error', () => socket.destroy());
    });
    if (open) return;
    if (Date.now() >= deadline) {
      throw new Error(
        `Nothing listens on port ${port} for the service "${name}"; start the service before the channel, which waits ${Math.round(timeoutMs / 1000)} second(s) for it.`,
      );
    }
    await sleep(Math.min(intervalMs, Math.max(deadline - Date.now(), 0)));
  }
}

// Opens the channel in front of the services, waits for each to listen, checks the channel through the tunnel as a
// worker would, publishes it, says so in the state, and keeps it open until the stop file appears. When it cannot, it
// says why in the state and tells waiting workers, so that they fail at once.
export async function serveHost(options: ServeHostOptions): Promise<void> {
  const { name, files, serviceTimeoutMs = 60_000, pid = process.pid, activityMs = 1_000, ...rest } = options;
  const activity = trackActivity();
  await writeState(files.state, { status: 'starting', pid });
  let channel: ReturnType<typeof hostChannel> | undefined;
  try {
    channel = hostChannel({
      ...rest,
      id: name,
      onEvent: (event) => {
        activity.onEvent(event);
        return options.onEvent?.(event);
      },
    });
    await Promise.all(
      Object.entries(options.services).map(([service, port]) => waitForService(service, port, serviceTimeoutMs)),
    );
    const opened = await channel.opened;
    const openedAt = Date.now();
    await channel.reach();
    // Says when a tunnel that lasts only so long closes, so that a person who connects knows how long they have.
    const { expiresMinutes } = options.tunnel.kind;
    await channel.publish(
      expiresMinutes === undefined ? {} : { expires: new Date(openedAt + expiresMinutes * 60_000).toISOString() },
    );
    await writeState(files.state, { status: 'ready', pid, endpoint: `${opened.host}:${opened.port}` });
  } catch (error) {
    const reason = message(error);
    options.log(`The channel failed: ${reason}`);
    await Promise.allSettled([
      publishFailure(name, reason, options.artifacts),
      writeState(files.state, { status: 'failed', pid, error: reason }),
      channel?.close(),
    ]);
    return;
  }
  // Whoever holds the host open reads this to see whether anyone is still connected.
  const writer = setInterval(() => {
    const taken = activity.take();
    if (taken) void writeActivity(files.activity, taken).catch(() => undefined);
  }, activityMs);
  await waitForStop(files.stop);
  clearInterval(writer);
  await channel.close();
}

export interface StartHostOptions {
  // The script that calls serveHost, which runs as the detached process.
  entry: string;
  env: NodeJS.ProcessEnv;
  files: Files;
  startTimeoutMs?: number;
  // Starts the process, which tests replace.
  spawn?: typeof spawnDetached;
}

// Starts the process that serves the channel and waits until it is ready. Fails with its reason when it cannot be.
export async function startHost(options: StartHostOptions): Promise<{ pid: number; state: State }> {
  const { entry, env, files, startTimeoutMs = 180_000, spawn = spawnDetached } = options;
  await removeFiles(files);
  const pid = spawn(entry, env, files.log);
  const state = await waitForState(files.state, pid, startTimeoutMs);
  if (state.status === 'failed') throw new Error(state.error ?? 'The channel failed.');
  return { pid, state };
}

export interface FinishHostOptions {
  name: string;
  files: Files;
  pid: number;
  // How many workers to wait for, and for how long, before the channel closes.
  workers?: number;
  timeoutMs?: number;
  // How long to keep the services open after the workers are done, or for a host with no workers at the end of its job,
  // unless a job releases it first. Nothing, or 0, closes the channel at once.
  holdMs?: number;
  // How long the hold lasts after the last person that connected has left, 2 minutes unless given another.
  idleMs?: number;
  log: (line: string) => void;
  artifacts?: ArtifactClient;
  graceMs?: number;
  intervalMs?: number;
}

// Waits for the workers that are expected to be done, holds the services open for as long as it is asked to, and closes
// the channel. Returns how many workers were done, which is fewer than expected when the timeout came first, and
// nothing when it did not wait.
export async function finishHost(options: FinishHostOptions): Promise<number | undefined> {
  const {
    name,
    files,
    pid,
    workers,
    timeoutMs = 3_600_000,
    holdMs = 0,
    idleMs,
    log,
    artifacts,
    graceMs,
    intervalMs,
  } = options;
  const left =
    workers === undefined ? undefined : await waitForLeft(name, workers, timeoutMs, log, artifacts, intervalMs);
  if (holdMs > 0) {
    await holdOpen({
      name,
      holdMs,
      log,
      activity: () => readActivity(files.activity),
      ...(artifacts ? { artifacts } : {}),
      ...(intervalMs ? { intervalMs } : {}),
      ...(idleMs === undefined ? {} : { idleMs }),
    });
  }
  await stopDetached(files, pid, graceMs);
  return left;
}
