import { message } from './client.js';
import { joinChannel } from './channel.js';
import { removeFiles, spawnDetached, stopDetached, waitForState, waitForStop, writeState, } from './detached.js';
import { discoverChannelEndpoint, parseChannelEndpoint, pollInterval, publishLeft } from './endpoint.js';
// Waits for the host's channel, joins it, says in the state which local port reaches each service, and keeps the
// passages open until the stop file appears. When it cannot join, it says why in the state.
export async function serveJoin(options) {
    const { name, files, discoverTimeoutMs = 600_000, intervalMs = pollInterval, artifacts, pid = process.pid, ...join } = options;
    await writeState(files.state, { status: 'starting', pid });
    let joined;
    try {
        const channel = await discoverChannelEndpoint(name, discoverTimeoutMs, intervalMs, options.log, parseChannelEndpoint, artifacts);
        joined = await joinChannel(channel, { ...join, id: name });
        const ports = Object.fromEntries(Object.entries(joined.services).map(([service, { port }]) => [service, port]));
        await writeState(files.state, { status: 'ready', pid, ports });
    }
    catch (error) {
        options.log(`Could not join the channel: ${message(error)}`);
        await writeState(files.state, { status: 'failed', pid, error: message(error) });
        return;
    }
    await waitForStop(files.stop);
    joined.close();
}
// Starts the process that joins the channel and waits until it has, and returns the local port of each service. Fails
// with the reason when it cannot join.
export async function startJoin(options) {
    const { entry, env, files, startTimeoutMs = 660_000, spawn = spawnDetached } = options;
    await removeFiles(files);
    const pid = spawn(entry, env, files.log);
    const state = await waitForState(files.state, pid, startTimeoutMs);
    if (state.status === 'failed' || state.ports === undefined) {
        throw new Error(state.error ?? 'Could not join the channel.');
    }
    return { pid, ports: state.ports };
}
// Closes the passages, and then tells the host that this worker is done with the channel.
export async function finishJoin(options) {
    const { name, files, pid, artifacts, graceMs } = options;
    await stopDetached(files, pid, graceMs);
    await publishLeft(name, artifacts);
}
