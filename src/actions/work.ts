import type { ArtifactClient } from '@actions/artifact';
import * as core from '@actions/core';
import { rm } from 'node:fs/promises';
import { parseName, parseSeconds, parseServiceNames } from '../action-inputs.js';
import { actionsKeyCache } from '../channel.js';
import { filesOf, readState, stopDetached, type Files } from '../detached.js';
import { publishLeft } from '../endpoint.js';
import { finishJoin, serveJoin, startJoin } from '../join.js';
import { checkScope, DEFAULT_SCOPE } from '../scope.js';
import { replayLog } from './run.js';

// the work action. The main step starts the detached process, which the entry serve.mjs runs, with its settings in an
// environment variable, and the post step tells the host that this worker is done and stops it.

// The environment variable that carries the settings to the detached process.
export const WORK_SETTINGS = 'ACTIONS_TUNNEL_WORK_SETTINGS';

export interface WorkSettings {
  name: string;
  services: string[] | undefined;
  scope: string;
  // How long to wait for the host to publish its channel.
  timeoutSeconds: number;
}

const input = (name: string) => core.getInput(name);

// Reads and checks the inputs of the work action.
export function readWorkInputs(): WorkSettings {
  return {
    name: parseName(input('name')),
    services: parseServiceNames(input('services')),
    scope: checkScope(input('scope').trim() || DEFAULT_SCOPE),
    timeoutSeconds: parseSeconds('timeout', input('timeout'), 300),
  };
}

// The main step: starts the process that joins and waits until it has, then reports the local port of each service.
export async function workMain(entry: string): Promise<void> {
  const settings = readWorkInputs();
  const files = filesOf('join', settings.name);
  // Saved before the worker joins, so that the post step can tell the host that it is done even when it never joined.
  core.saveState('name', settings.name);
  core.saveState('files', JSON.stringify(files));
  try {
    const started = await startJoin({
      entry,
      env: { ...process.env, [WORK_SETTINGS]: JSON.stringify(settings) },
      files,
      startTimeoutMs: (settings.timeoutSeconds + 60) * 1000,
    });
    core.saveState('pid', String(started.pid));
    core.setOutput('ports', JSON.stringify(started.ports));
    for (const [service, port] of Object.entries(started.ports)) {
      core.setOutput(`port-${service}`, String(port));
      core.info(`The service "${service}" is at 127.0.0.1:${port}.`);
    }
  } catch (error) {
    const pid = (await readState(files.state))?.pid;
    if (pid !== undefined) {
      core.saveState('pid', String(pid));
      await stopDetached(files, pid, 2_000);
    }
    throw error;
  } finally {
    core.saveState('logged', String(await replayLog(files.log)));
  }
}

// The detached process: reads the settings that the main step passed on, and keeps the passages open until it is
// stopped.
export async function workServe(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const settings = JSON.parse(env[WORK_SETTINGS] ?? '') as WorkSettings;
  await serveJoin({
    name: settings.name,
    files: filesOf('join', settings.name),
    scope: settings.scope,
    ...(settings.services === undefined ? {} : { services: settings.services }),
    discoverTimeoutMs: settings.timeoutSeconds * 1000,
    keyCache: actionsKeyCache,
    log: (line) => console.log(line),
    hide: (secret) => core.setSecret(secret),
  });
}

// The post step: closes the passages, if there are any, and tells the host that this worker is done, which the host
// counts whether or not the worker joined, so that it does not wait for a worker that failed.
export async function workPost(artifacts?: ArtifactClient): Promise<void> {
  const name = core.getState('name');
  if (!name) {
    core.info('The worker did not start, so there is nothing to close.');
    return;
  }
  const files = JSON.parse(core.getState('files')) as Files;
  const pid = Number(core.getState('pid'));
  if (pid) await finishJoin({ name, files, pid, ...(artifacts ? { artifacts } : {}) });
  else await publishLeft(name, artifacts);
  await replayLog(files.log, Number(core.getState('logged')));
  await Promise.all(Object.values(files).map((file) => rm(file, { force: true })));
}
