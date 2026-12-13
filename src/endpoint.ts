import { randomUUID } from 'node:crypto';
import { ArtifactNotFoundError, DefaultArtifactClient, type ArtifactClient } from '@actions/artifact';
import { artifactOf, downloadFile, upload } from './artifacts.js';
import { message, sleep, type Endpoint } from './client.js';
import type { Activity } from './detached.js';
import { isServiceName } from './scope.js';
import { isLogin } from './ssh.js';

// How workers prove that they belong to the run through the host's gate: with OIDC tokens, with the key that
// the host saves in the Actions cache, or not at all.
export type Auth = 'oidc' | 'key' | 'none';

const AUTHS: unknown[] = ['oidc', 'key', 'none'] satisfies Auth[];

// Where workers find the channel: its public address, how to get through to it, and, when the gate speaks TLS, the only
// certificate, in PEM, that workers trust it to present, and the names of its services. Ports stay on the host.
export interface ChannelEndpoint extends Endpoint {
  auth: Auth;
  services: string[];
  cert?: string;
  // The GitHub logins that may connect from outside the run with an ssh key, when there are any.
  allow?: string[];
}

// What the host publishes for the channel: its endpoint, and any other strings that its user adds, which workers
// read from the same artifact.
export interface PublishedChannel extends ChannelEndpoint {
  extra: Record<string, string>;
}

// The artifact that carries the endpoint.
export const artifactName = artifactOf('endpoint');

// The host failed before workers could connect, so waiting longer will not help.
export class HostFailedError extends Error {}

const CERTIFICATE = /^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n$/;

const KNOWN = ['host', 'port', 'auth', 'services', 'cert', 'allow'];

export function parseChannelEndpoint(text: string): PublishedChannel {
  const value = JSON.parse(text) as Record<string, unknown>;
  if (typeof value.error === 'string') throw new HostFailedError(`The host failed: ${value.error}`);
  if (
    typeof value.host !== 'string' ||
    typeof value.port !== 'number' ||
    !AUTHS.includes(value.auth) ||
    !Array.isArray(value.services) ||
    value.services.length === 0 ||
    !value.services.every(isServiceName) ||
    (value.cert !== undefined && (typeof value.cert !== 'string' || !CERTIFICATE.test(value.cert))) ||
    (value.allow !== undefined && (!Array.isArray(value.allow) || !value.allow.every(isLogin)))
  ) {
    throw new Error(`The endpoint artifact holds no endpoint: ${text}`);
  }
  const extra = Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => !KNOWN.includes(entry[0]) && typeof entry[1] === 'string',
    ),
  );
  const published = {
    host: value.host,
    port: value.port,
    auth: value.auth as Auth,
    services: value.services as string[],
    extra,
  };
  return {
    ...published,
    ...(value.cert === undefined ? {} : { cert: value.cert as string }),
    ...(value.allow === undefined ? {} : { allow: value.allow as string[] }),
  };
}

export async function publishChannelEndpoint(
  name: string,
  endpoint: Endpoint,
  auth: Auth,
  services: string[],
  cert: string | undefined,
  extra: Record<string, string> = {},
  artifacts: ArtifactClient = new DefaultArtifactClient(),
  allow: string[] = [],
): Promise<void> {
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
export async function publishFailure(
  name: string,
  error: string,
  artifacts: ArtifactClient = new DefaultArtifactClient(),
): Promise<void> {
  await upload(artifactName(name), { error }, artifacts);
}

// How long a worker waits before it checks again for the host's endpoint, given how long it has waited: every
// second in the first minute, when a host that starts with the workers publishes, then every 5 seconds.
export function pollInterval(waitedMs: number): number {
  return waitedMs < 60_000 ? 1_000 : 5_000;
}

// Waits for the host to publish its endpoint, checking every interval, a number or one given by how long it has
// waited, until the timeout. The parse function reads the artifact, and may reject what it holds.
export async function discoverChannelEndpoint<T>(
  name: string,
  timeoutMs: number,
  intervalMs: number | ((waitedMs: number) => number),
  log: (line: string) => void,
  parse: (text: string) => T,
  client: ArtifactClient = new DefaultArtifactClient(),
): Promise<T> {
  const artifact = artifactName(name);
  const started = Date.now();
  const deadline = started + timeoutMs;
  log(`Waiting for the host to publish ${artifact}.`);
  for (;;) {
    try {
      const { artifact: found } = await client.getArtifact(artifact);
      return parse(await downloadFile(client, found.id));
    } catch (error) {
      if (error instanceof HostFailedError) throw error;
      if (!(error instanceof ArtifactNotFoundError)) log(`Could not read ${artifact}: ${message(error)}`);
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `The host did not publish ${artifact} within ${Math.round(timeoutMs / 1000)} second(s); check that a host with the same name runs in this workflow.`,
      );
    }
    const interval = typeof intervalMs === 'number' ? intervalMs : intervalMs(Date.now() - started);
    await sleep(interval);
  }
}

// Workers that are done with the channel each upload an artifact of their own under this prefix, so that the host can
// wait for as many as it expects before it closes the channel.
export function leftPrefix(name: string, attempt = process.env.GITHUB_RUN_ATTEMPT ?? '1'): string {
  return `${name}-left-${attempt}-`;
}

// Tells the host that this worker is done with the channel.
export async function publishLeft(
  name: string,
  artifacts: ArtifactClient = new DefaultArtifactClient(),
  id: string = randomUUID(),
): Promise<void> {
  await upload(`${leftPrefix(name)}${id}`, { left: true }, artifacts);
}

// How many workers have said that they are done with the channel.
export async function countLeft(
  name: string,
  artifacts: ArtifactClient = new DefaultArtifactClient(),
): Promise<number> {
  const prefix = leftPrefix(name);
  const { artifacts: found } = await artifacts.listArtifacts();
  return found.filter((artifact) => artifact.name.startsWith(prefix)).length;
}

// A job of the run that wants the host to stop holding its services open leaves a marker of its own under this prefix.
// It is not a worker that is done, so it has a prefix apart from the markers of workers.
export function releasePrefix(name: string, attempt = process.env.GITHUB_RUN_ATTEMPT ?? '1'): string {
  return `${name}-release-${attempt}-`;
}

// Tells the host that whoever held its services open is done, so that it can stop.
export async function publishRelease(
  name: string,
  artifacts: ArtifactClient = new DefaultArtifactClient(),
  id: string = randomUUID(),
): Promise<void> {
  await upload(`${releasePrefix(name)}${id}`, { release: true }, artifacts);
}

// Whether a job has released the host.
export async function isReleased(
  name: string,
  artifacts: ArtifactClient = new DefaultArtifactClient(),
): Promise<boolean> {
  const prefix = releasePrefix(name);
  const { artifacts: found } = await artifacts.listArtifacts();
  return found.some((artifact) => artifact.name.startsWith(prefix));
}

export interface HoldOptions {
  name: string;
  // How long to hold the services open at most.
  holdMs: number;
  log: (line: string) => void;
  artifacts?: ArtifactClient;
  // How often to look for a release, and how often to say how long is left.
  intervalMs?: number;
  minuteMs?: number;
  // Who is connected through the host's gate. When it is given, the hold ends once a person has connected and left, and
  // nobody has connected for idleMs since, since a person who is done cannot tell the host.
  activity?: () => Promise<Activity | undefined>;
  idleMs?: number;
}

// Keeps the host's services open for up to holdMs, until a job releases it or, with activity, until the people who
// connected during the hold have left and none has come back for idleMs, and says how much time is left every minute.
// A check that fails counts as no news. Returns whether something ended it before the time was up.
export async function holdOpen(options: HoldOptions): Promise<boolean> {
  const { name, holdMs, log, artifacts, intervalMs = 5_000, minuteMs = 60_000, activity, idleMs = 120_000 } = options;
  const deadline = Date.now() + holdMs;
  // The connections that came before the hold are not the people that it waits for.
  const before = (await activity?.().catch(() => undefined))?.total ?? 0;
  let nextSaid = Date.now();
  for (;;) {
    const now = Date.now();
    if (now >= nextSaid) {
      log(
        `The host holds the services open for ${Math.max(1, Math.ceil((deadline - now) / minuteMs))} more minute(s).`,
      );
      nextSaid = now + minuteMs;
    }
    try {
      if (await isReleased(name, artifacts)) {
        log('The host was released, so it stops holding the services open.');
        return true;
      }
    } catch (error) {
      log(`Could not look for a release: ${message(error)}`);
    }
    const seen = await activity?.().catch(() => undefined);
    if (
      seen !== undefined &&
      seen.total > before &&
      seen.open === 0 &&
      seen.lastClosed !== undefined &&
      Date.now() - seen.lastClosed >= idleMs
    ) {
      log(
        `Nobody has been connected for ${Math.round(idleMs / 1000)} second(s) since the last person left, so the host stops holding the services open.`,
      );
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
export async function waitForLeft(
  name: string,
  expected: number,
  timeoutMs: number,
  log: (line: string) => void,
  artifacts: ArtifactClient = new DefaultArtifactClient(),
  intervalMs = 5_000,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  let count = 0;
  let said = -1;
  for (;;) {
    try {
      count = await countLeft(name, artifacts);
    } catch (error) {
      log(`Could not count the workers that are done: ${message(error)}`);
    }
    if (count !== said) {
      log(`${count} of ${expected} worker(s) are done with the channel.`);
      said = count;
    }
    if (count >= expected || Date.now() >= deadline) return count;
    await sleep(Math.min(intervalMs, Math.max(deadline - Date.now(), 0)));
  }
}
