import * as actionsCache from '@actions/cache';
import * as core from '@actions/core';
import { rm } from 'node:fs/promises';
import { parseAllow, parseHold, parseName, parseSeconds, parseServices, parseWorkers } from '../action-inputs.js';
import { actionsKeyCache } from '../channel.js';
import { filesOf, readState, stopDetached } from '../detached.js';
import { finishHost, serveHost, startHost } from '../host.js';
import { parseAuth, parseEncrypt } from '../inputs.js';
import { checkScope, DEFAULT_SCOPE } from '../scope.js';
import { parseTunnel } from '../tunnels/index.js';
import { replayLog } from './run.js';
// The host action. The main step starts the detached process, which the entry serve.mjs runs, with its settings in an
// environment variable, and the post step waits for the workers and stops it.
// The environment variable that carries the settings to the detached process.
export const HOST_SETTINGS = 'ACTIONS_TUNNEL_HOST_SETTINGS';
const input = (name) => core.getInput(name);
// Reads and checks the inputs of the host action, so that a mistake fails the step before anything starts.
export function readHostInputs() {
    const tunnel = input('tunnel').trim() || 'pinggy';
    parseTunnel(tunnel);
    const timeoutSeconds = parseSeconds('timeout', input('timeout'), 300);
    return {
        name: parseName(input('name')),
        services: parseServices(input('services')),
        auth: parseAuth(input('auth') || 'auto'),
        encrypt: parseEncrypt(input('encrypt')),
        tunnel,
        scope: checkScope(input('scope').trim() || DEFAULT_SCOPE),
        allow: parseAllow(input('allow')),
        startTimeoutSeconds: parseSeconds('start-timeout', input('start-timeout'), 60),
        workers: parseWorkers(input('workers')),
        timeoutSeconds,
        holdMinutes: parseHold(input('hold'), timeoutSeconds),
    };
}
// The main step: starts the host and waits until it is ready, and fails with the reason when it is not.
export async function hostMain(entry) {
    const { workers, timeoutSeconds, holdMinutes, ...settings } = readHostInputs();
    const { kind } = parseTunnel(settings.tunnel);
    if (workers !== undefined && kind.expiresMinutes !== undefined && timeoutSeconds > kind.expiresMinutes * 60) {
        core.warning(`Free ${kind.name} tunnels close after ${kind.expiresMinutes} minutes, so the workers lose the services if they run longer.`);
    }
    const files = filesOf('host', settings.name);
    try {
        // The process serves the services and the tunnel, which take a minute to open after the services listen.
        const started = await startHost({
            entry,
            env: { ...process.env, [HOST_SETTINGS]: JSON.stringify(settings) },
            files,
            startTimeoutMs: (settings.startTimeoutSeconds + 120) * 1000,
        });
        core.saveState('pid', String(started.pid));
        core.saveState('name', settings.name);
        core.saveState('files', JSON.stringify(files));
        core.saveState('timeout', String(timeoutSeconds));
        core.saveState('hold', String(holdMinutes));
        if (workers !== undefined)
            core.saveState('workers', String(workers));
        core.setOutput('address', started.state.endpoint ?? '');
        core.info(`The host serves ${Object.keys(settings.services).join(', ')} at ${started.state.endpoint}.`);
    }
    catch (error) {
        // A process that is still running would keep the job from ending.
        const pid = (await readState(files.state))?.pid;
        if (pid !== undefined)
            await stopDetached(files, pid, 2_000);
        throw error;
    }
    finally {
        core.saveState('logged', String(await replayLog(files.log)));
    }
}
// The detached process: reads the settings that the main step passed on, and serves the channel until it is stopped.
export async function hostServe(env = process.env) {
    const settings = JSON.parse(env[HOST_SETTINGS] ?? '');
    await serveHost({
        name: settings.name,
        files: filesOf('host', settings.name),
        services: settings.services,
        auth: settings.auth,
        encrypt: settings.encrypt,
        tunnel: parseTunnel(settings.tunnel),
        scope: settings.scope,
        allow: settings.allow,
        keyCache: actionsKeyCache,
        cacheAvailable: actionsCache.isFeatureAvailable(),
        serviceTimeoutMs: settings.startTimeoutSeconds * 1000,
        log: (line) => console.log(line),
        warn: (line) => console.log(`Warning: ${line}`),
        hide: (secret) => core.setSecret(secret),
    });
}
// The post step: waits for the workers that are expected, up to the timeout, and stops the host.
export async function hostPost(artifacts) {
    const pid = Number(core.getState('pid'));
    if (!pid) {
        core.info('The host did not start, so there is nothing to stop.');
        return;
    }
    const name = core.getState('name');
    const files = JSON.parse(core.getState('files'));
    const workersText = core.getState('workers');
    const workers = workersText === '' ? undefined : Number(workersText);
    const timeoutSeconds = Number(core.getState('timeout'));
    const holdMinutes = Number(core.getState('hold'));
    if (workers !== undefined)
        core.info(`Waiting up to ${timeoutSeconds} second(s) for ${workers} worker(s) to be done.`);
    const left = await finishHost({
        name,
        files,
        pid,
        ...(workers === undefined ? {} : { workers }),
        timeoutMs: timeoutSeconds * 1000,
        holdMs: holdMinutes * 60_000,
        ...(artifacts ? { artifacts } : {}),
        log: (line) => core.info(line),
    });
    if (workers !== undefined && left !== undefined && left < workers) {
        core.warning(`Only ${left} of ${workers} worker(s) were done when the host stopped.`);
    }
    await replayLog(files.log, Number(core.getState('logged')));
    await Promise.all(Object.values(files).map((file) => rm(file, { force: true })));
}
