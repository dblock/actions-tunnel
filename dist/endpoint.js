import { randomUUID } from 'node:crypto';
import { ArtifactNotFoundError, DefaultArtifactClient } from '@actions/artifact';
import { artifactOf, downloadFile, upload } from './artifacts.js';
import { message, sleep } from './client.js';
import { isServiceName } from './scope.js';
import { isLogin } from './ssh.js';
const AUTHS = ['oidc', 'key', 'none'];
// The artifact that carries the endpoint.
export const artifactName = artifactOf('endpoint');
// The host failed before workers could connect, so waiting longer will not help.
export class HostFailedError extends Error {
}
const CERTIFICATE = /^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n$/;
const KNOWN = ['host', 'port', 'auth', 'services', 'cert', 'allow'];
export function parseChannelEndpoint(text) {
    const value = JSON.parse(text);
    if (typeof value.error === 'string')
        throw new HostFailedError(`The host failed: ${value.error}`);
    if (typeof value.host !== 'string' ||
        typeof value.port !== 'number' ||
        !AUTHS.includes(value.auth) ||
        !Array.isArray(value.services) ||
        value.services.length === 0 ||
        !value.services.every(isServiceName) ||
        (value.cert !== undefined && (typeof value.cert !== 'string' || !CERTIFICATE.test(value.cert))) ||
        (value.allow !== undefined && (!Array.isArray(value.allow) || !value.allow.every(isLogin)))) {
        throw new Error(`The endpoint artifact holds no endpoint: ${text}`);
    }
    const extra = Object.fromEntries(Object.entries(value).filter((entry) => !KNOWN.includes(entry[0]) && typeof entry[1] === 'string'));
    const published = {
        host: value.host,
        port: value.port,
        auth: value.auth,
        services: value.services,
        extra,
    };
    return {
        ...published,
        ...(value.cert === undefined ? {} : { cert: value.cert }),
        ...(value.allow === undefined ? {} : { allow: value.allow }),
    };
}
export async function publishChannelEndpoint(name, endpoint, auth, services, cert, extra = {}, artifacts = new DefaultArtifactClient(), allow = []) {
    const published = {
        ...extra,
        host: endpoint.host,
        port: endpoint.port,
        auth,
        services,
        ...(cert === undefined ? {} : { cert }),
        ...(allow.length === 0 ? {} : { allow }),
    };
    await upload(artifactName(name), published, artifacts);
}
// Tells waiting workers that the host failed, so that they fail at once with its error.
export async function publishFailure(name, error, artifacts = new DefaultArtifactClient()) {
    await upload(artifactName(name), { error }, artifacts);
}
// How long a worker waits before it checks again for the host's endpoint, given how long it has waited: every
// second in the first minute, when a host that starts with the workers publishes, then every 5 seconds.
export function pollInterval(waitedMs) {
    return waitedMs < 60_000 ? 1_000 : 5_000;
}
// Waits for the host to publish its endpoint, checking every interval, a number or one given by how long it has
// waited, until the timeout. The parse function reads the artifact, and may reject what it holds.
export async function discoverChannelEndpoint(name, timeoutMs, intervalMs, log, parse, client = new DefaultArtifactClient()) {
    const artifact = artifactName(name);
    const started = Date.now();
    const deadline = started + timeoutMs;
    log(`Waiting for the host to publish ${artifact}.`);
    for (;;) {
        try {
            const { artifact: found } = await client.getArtifact(artifact);
            return parse(await downloadFile(client, found.id));
        }
        catch (error) {
            if (error instanceof HostFailedError)
                throw error;
            if (!(error instanceof ArtifactNotFoundError))
                log(`Could not read ${artifact}: ${message(error)}`);
        }
        if (Date.now() >= deadline) {
            throw new Error(`The host did not publish ${artifact} within ${Math.round(timeoutMs / 1000)} second(s); check that a host with the same name runs in this workflow.`);
        }
        const interval = typeof intervalMs === 'number' ? intervalMs : intervalMs(Date.now() - started);
        await sleep(interval);
    }
}
// Workers that are done with the channel each upload an artifact of their own under this prefix, so that the host can
// wait for as many as it expects before it closes the channel.
export function leftPrefix(name, attempt = process.env.GITHUB_RUN_ATTEMPT ?? '1') {
    return `${name}-left-${attempt}-`;
}
// Tells the host that this worker is done with the channel.
export async function publishLeft(name, artifacts = new DefaultArtifactClient(), id = randomUUID()) {
    await upload(`${leftPrefix(name)}${id}`, { left: true }, artifacts);
}
// How many workers have said that they are done with the channel.
export async function countLeft(name, artifacts = new DefaultArtifactClient()) {
    const prefix = leftPrefix(name);
    const { artifacts: found } = await artifacts.listArtifacts();
    return found.filter((artifact) => artifact.name.startsWith(prefix)).length;
}
// A job of the run that wants the host to stop holding its services open leaves a marker of its own under this prefix.
// It is not a worker that is done, so it has a prefix apart from the markers of workers.
export function releasePrefix(name, attempt = process.env.GITHUB_RUN_ATTEMPT ?? '1') {
    return `${name}-release-${attempt}-`;
}
// Tells the host that whoever held its services open is done, so that it can stop.
export async function publishRelease(name, artifacts = new DefaultArtifactClient(), id = randomUUID()) {
    await upload(`${releasePrefix(name)}${id}`, { release: true }, artifacts);
}
// Whether a job has released the host.
export async function isReleased(name, artifacts = new DefaultArtifactClient()) {
    const prefix = releasePrefix(name);
    const { artifacts: found } = await artifacts.listArtifacts();
    return found.some((artifact) => artifact.name.startsWith(prefix));
}
// Keeps the host's services open for up to holdMs, until a job releases it or, with activity, until the people who
// connected during the hold have left and none has come back for idleMs, and says how much time is left every minute.
// A check that fails counts as no news. Returns whether something ended it before the time was up.
export async function holdOpen(options) {
    const { name, holdMs, log, artifacts, intervalMs = 5_000, minuteMs = 60_000, activity, idleMs = 120_000 } = options;
    const deadline = Date.now() + holdMs;
    // The connections that came before the hold are not the people that it waits for.
    const before = (await activity?.().catch(() => undefined))?.total ?? 0;
    let nextSaid = Date.now();
    for (;;) {
        const now = Date.now();
        if (now >= nextSaid) {
            log(`The host holds the services open for ${Math.max(1, Math.ceil((deadline - now) / minuteMs))} more minute(s).`);
            nextSaid = now + minuteMs;
        }
        try {
            if (await isReleased(name, artifacts)) {
                log('The host was released, so it stops holding the services open.');
                return true;
            }
        }
        catch (error) {
            log(`Could not look for a release: ${message(error)}`);
        }
        const seen = await activity?.().catch(() => undefined);
        if (seen !== undefined &&
            seen.total > before &&
            seen.open === 0 &&
            seen.lastClosed !== undefined &&
            Date.now() - seen.lastClosed >= idleMs) {
            log(`Nobody has been connected for ${Math.round(idleMs / 1000)} second(s) since the last person left, so the host stops holding the services open.`);
            return true;
        }
        const after = Date.now();
        if (after >= deadline) {
            log('The time to hold the services open is over.');
            return false;
        }
        await sleep(Math.min(intervalMs, deadline - after, Math.max(nextSaid - after, 0)));
    }
}
// Waits until the expected number of workers are done, or the timeout, and returns how many are. A check that fails
// counts as no news, since the next one may work.
export async function waitForLeft(name, expected, timeoutMs, log, artifacts = new DefaultArtifactClient(), intervalMs = 5_000) {
    const deadline = Date.now() + timeoutMs;
    let count = 0;
    let said = -1;
    for (;;) {
        try {
            count = await countLeft(name, artifacts);
        }
        catch (error) {
            log(`Could not count the workers that are done: ${message(error)}`);
        }
        if (count !== said) {
            log(`${count} of ${expected} worker(s) are done with the channel.`);
            said = count;
        }
        if (count >= expected || Date.now() >= deadline)
            return count;
        await sleep(Math.min(intervalMs, Math.max(deadline - Date.now(), 0)));
    }
}
