import type { ArtifactClient } from '@actions/artifact';
import * as actionsCache from '@actions/cache';
import { message, type Endpoint } from './client.js';
import type { TunnelSpec } from './tunnels/index.js';
import { makeCertificate, type Certificate } from './certificate.js';
import { publishChannelEndpoint, type Auth, type ChannelEndpoint } from './endpoint.js';
import { emitter, type EventHandler } from './events.js';
import { openGate, openPassage, type Answer, type Gate, type Passage, type Verify } from './gate.js';
import { certificateAnswer, certificateVerifier, restoreKey, saveKey, secretLines, type KeyCache } from './key.js';
import type { AuthInput } from './inputs.js';
import { checkScope, checkServiceName, DEFAULT_SCOPE } from './scope.js';
import { audience, gated, requestToken, runClaims, verifier } from './oidc.js';
import { cachedKeys, checkLogin, githubKeys, sshVerifier, withSsh, type KeyFetcher } from './ssh.js';

// A private channel between the jobs of a run. The host runs it in front of named services on its own runner, such
// as a database, and workers join it, to reach those services as if they were local. It is the only way that the
// host and the workers reach each other, and it holds all of what keeps others out:
//
// - a tunnel, which gives the host's runner a public address;
// - a gate in front of the services, which lets in only the jobs of the run, by their OIDC tokens or by a key that the
//   host saved in the Actions cache, and sends each connection to the service that it names;
// - TLS with a certificate that the host made for the run, which workers trust and no other, so that whoever
//   runs the tunnel can neither read nor change what passes;
// - a passage on each worker's runner, which answers the gate for the worker's own processes.
//
// Nothing here knows what the service is. The code that uses a channel keeps its own state and protocol.

// Entries with a key restore on every system, since workers run on other systems than the host.
export const actionsKeyCache: KeyCache = {
  restore: (paths, key) => actionsCache.restoreCache(paths, key, [], {}, true),
  save: (paths, key) => actionsCache.saveCache(paths, key, {}, true),
};

export interface HostOptions {
  // The host's id, which names the key in the cache and the artifact that publishes the endpoint.
  id: string;
  auth: AuthInput;
  encrypt: boolean;
  tunnel: TunnelSpec;
  // The services to put the channel in front of, by name, each with its local port. There must be at least one.
  services: Record<string, number>;
  keyCache: KeyCache;
  // Whether this runner has the Actions cache, which holds the key.
  cacheAvailable: boolean;
  log: (line: string) => void;
  warn: (line: string) => void;
  // Keeps a value out of the job's logs.
  hide: (secret: string) => void;
  // Times how long a phase takes, such as opening the tunnel.
  time?: <T>(phase: string, work: Promise<T>) => Promise<T>;
  env?: NodeJS.ProcessEnv;
  workspace?: string;
  tunnelTimeoutMs?: number;
  // What the channel puts on the wire and in the cache, which workers must share. Defaults to actions-tunnel.
  scope?: string;
  // Where the endpoint is published, unless the run's own artifacts.
  artifacts?: ArtifactClient;
  // GitHub logins whose ssh keys may also connect from outside the run, in addition to the jobs that auth lets in. It
  // takes TLS, since a signature is tied to the gate's certificate.
  allow?: string[];
  // Finds the keys of a login, which is GitHub's list of them unless given another.
  sshKeys?: KeyFetcher;
  // Called with the events of the channel: the authentication attempts and connections at its gate, and the states of
  // its tunnel. An error that it throws is ignored.
  onEvent?: EventHandler;
}

export interface HostedChannel {
  // How workers prove that they belong to the run, and whether the channel is encrypted.
  auth: Auth;
  encrypted: boolean;
  // The public address, once the gate and the tunnel are open.
  opened: Promise<Endpoint>;
  // Connects as a worker would, to check that every service answers through the tunnel. Returns the local address of
  // each service that the host's own connections use.
  reach(): Promise<Record<string, Endpoint>>;
  // Tells workers where the channel is, with any strings that the caller adds, such as what the services are for.
  publish(extra?: Record<string, string>): Promise<void>;
  close(): Promise<void>;
}

// Hosts a channel in front of the services on local ports. It starts opening at once, and it throws at once when the
// run cannot be gated as auth asks, before the service starts.
export function hostChannel(options: HostOptions): HostedChannel {
  const { id, encrypt, tunnel, services, keyCache, log, warn, hide, env = process.env } = options;
  const { time = (_phase, work) => work, workspace, tunnelTimeoutMs = 60_000, scope = DEFAULT_SCOPE } = options;
  checkScope(scope);
  const emit = emitter(options.onEvent);
  const names = Object.keys(services).map(checkServiceName);
  if (names.length === 0) throw new Error('A channel needs at least one service.');
  const auth = gated(options.auth, warn, env, options.cacheAvailable);
  if (auth === 'key' && !encrypt) {
    throw new Error(
      'Workers prove themselves with a certificate when auth is key, which takes TLS, so the host runs nothing rather than send the traffic in the clear; set encrypt to true, or auth to oidc or none.',
    );
  }
  const allow = [...new Set((options.allow ?? []).map(checkLogin))];
  if (allow.length > 0 && (auth === 'none' || !encrypt)) {
    throw new Error(
      "The allowed logins prove themselves with a signature that is tied to the gate's certificate, which takes TLS, so the host runs nothing rather than send the traffic in the clear; set encrypt to true and auth to auto, oidc or key, or leave allow empty.",
    );
  }
  // Lets in the logins that sign an answer, whatever else the gate asks of the jobs of the run.
  const ssh =
    allow.length === 0 ? undefined : sshVerifier({ allow, keys: options.sshKeys ?? cachedKeys(githubKeys()), log });
  const accepting = (base: Verify): Verify => (ssh === undefined ? base : withSsh(base, ssh));
  // The certificate and key that workers prove themselves with, saved before they hear of the channel.
  const key =
    auth === 'key'
      ? saveKey(id, keyCache, workspace, scope).then((made) => {
          secretLines(made.key).forEach(hide);
          log('Workers prove that they belong to this run with a key that the host saved in the Actions cache.');
          return made;
        })
      : undefined;
  key?.catch(() => undefined);
  // With auth none, the gate still routes by name, and lets every connection in.
  const answer: Answer =
    auth === 'oidc' ? (challenge) => requestToken(audience(challenge, scope)) : key ? certificateAnswer : noneAnswer;
  // The gate speaks TLS with a certificate made for this run. Without a gate, there is nothing to speak it.
  const encrypted = auth !== 'none' && encrypt;
  const certificate = encrypted ? makeCertificate(new Date(), scope) : undefined;
  certificate?.catch(() => undefined);
  if (auth !== 'none' && !encrypted) warn("The service's traffic is not encrypted, since encrypt is false.");

  let gate: Gate | undefined;
  let tunneled: Awaited<ReturnType<typeof tunnel.kind.open>> | undefined;
  const passages: Passage[] = [];
  const opened = (async (): Promise<Endpoint> => {
    const made = await certificate;
    const gateOptions = {
      log,
      scope,
      ...(made ? { certificate: made } : {}),
      ...(options.onEvent ? { onEvent: options.onEvent } : {}),
    };
    const targets = Object.fromEntries(names.map((name) => [name, { host: '127.0.0.1', port: services[name]! }]));
    if (auth === 'oidc') {
      gate = await openGate(
        targets,
        accepting(verifier(runClaims(await requestToken(scope)), undefined, scope)),
        gateOptions,
      );
    } else if (key) {
      gate = await openGate(targets, accepting(certificateVerifier), {
        ...gateOptions,
        clients: (await key).cert,
        optionalClients: ssh !== undefined,
      });
    } else {
      gate = await openGate(targets, noneVerifier, gateOptions);
    }
    const provider = tunnel.kind.name;
    emit({ type: 'tunnel', state: 'starting', provider });
    tunneled = await time('tunnel', tunnel.kind.open(gate.port, tunnel.server, tunnelTimeoutMs));
    emit({ type: 'tunnel', state: 'ready', provider });
    return tunneled;
  })();
  // Whoever awaits it sees the failure, and the others are cleaned up by close.
  opened.catch(() => undefined);

  return {
    auth,
    encrypted,
    opened,
    async reach() {
      const address = await opened;
      const trust = (await certificate)?.cert;
      const identity = await key;
      const reached: Record<string, Endpoint> = {};
      for (const name of names) {
        const passage = await openPassage(address, name, answer, {
          log,
          scope,
          ...(trust === undefined ? {} : { trust }),
          ...(identity ? { identity } : {}),
        });
        passages.push(passage);
        await passage.check().catch((error: unknown) => {
          throw new Error(`The service "${name}" did not answer through the tunnel: ${message(error)}`);
        });
        reached[name] = { host: passage.host, port: passage.port };
      }
      return reached;
    },
    async publish(extra = {}) {
      await publishChannelEndpoint(
        id,
        await opened,
        auth,
        names,
        (await certificate)?.cert,
        extra,
        options.artifacts,
        allow,
      );
    },
    async close() {
      await Promise.allSettled([opened]);
      passages.forEach((passage) => passage.close());
      if (tunneled !== undefined) {
        tunneled.stop();
        emit({ type: 'tunnel', state: 'closed', provider: tunnel.kind.name });
      }
      gate?.close();
    },
  };
}

export interface JoinOptions {
  // The host's id, which names the key in the cache.
  id: string;
  keyCache: KeyCache;
  log: (line: string) => void;
  hide: (secret: string) => void;
  workspace?: string;
  // The scope of the channel that hosts it. Defaults to actions-tunnel.
  scope?: string;
  // The services to join, by name. Defaults to every service that the host published.
  services?: string[];
}

export interface JoinedChannel {
  // The local address of each joined service, through a passage that answers the gate.
  services: Record<string, Endpoint>;
  // Passes the gate once, which fails when the channel is gone.
  check(): Promise<void>;
  close(): void;
}

// Accepts every connection, as the gate does when auth is none.
const noneVerifier: Verify = () => Promise.resolve();
const noneAnswer: Answer = () => Promise.resolve('none');

// Joins the channel that the host published. Fails with the gate's reason when it refuses this job, which
// connecting to a passage would hide behind its retries. Each connection to a joined service goes through the gate
// of its own, so the services do not depend on each other.
export async function joinChannel(channel: ChannelEndpoint, options: JoinOptions): Promise<JoinedChannel> {
  const { id, keyCache, log, hide, workspace, scope = DEFAULT_SCOPE } = options;
  checkScope(scope);
  const wanted = wantedServices(channel, options.services);
  let answer: Answer = noneAnswer;
  let identity: Certificate | undefined;
  if (channel.auth === 'oidc') {
    answer = (challenge) => requestToken(audience(challenge, scope));
  } else if (channel.auth === 'key') {
    identity = await restoreKey(id, keyCache, { scope, ...(workspace === undefined ? {} : { workspace }) });
    secretLines(identity.key).forEach(hide);
    answer = certificateAnswer;
  }
  return openPassages(channel, wanted, () => answer, { log, scope, ...(identity ? { identity } : {}) });
}

// The names of the services to join, which must be ones that the host published.
function wantedServices(channel: ChannelEndpoint, services: string[] | undefined): string[] {
  const wanted = [...new Set(services ?? channel.services)];
  if (wanted.length === 0) throw new Error('A worker must join at least one service.');
  for (const name of wanted) {
    if (!channel.services.includes(name)) {
      throw new Error(`The host publishes no service "${name}"; its services are ${channel.services.join(', ')}.`);
    }
  }
  return wanted;
}

interface PassageSettings {
  log: (line: string) => void;
  scope: string;
  identity?: Certificate;
  ports?: Record<string, number>;
}

// Opens a passage to each of the services, and checks that the gate lets each one through, closing them all when one
// does not.
async function openPassages(
  channel: ChannelEndpoint,
  wanted: string[],
  answerFor: (service: string) => Answer,
  { log, scope, identity, ports = {} }: PassageSettings,
): Promise<JoinedChannel> {
  const passages: Passage[] = [];
  const close = () => passages.forEach((passage) => passage.close());
  try {
    for (const name of wanted) {
      const passage = await openPassage(channel, name, answerFor(name), {
        log,
        scope,
        ...(channel.cert === undefined ? {} : { trust: channel.cert }),
        ...(identity ? { identity } : {}),
        ...(ports[name] === undefined ? {} : { port: ports[name] }),
      });
      passages.push(passage);
      await passage.check();
    }
  } catch (error) {
    close();
    throw error;
  }
  return {
    services: Object.fromEntries(
      wanted.map((name, index) => [name, { host: passages[index]!.host, port: passages[index]!.port }]),
    ),
    // Passes the gate once through the first service, which a client that must notice a closed tunnel does now and then.
    check: () => passages[0]!.check(),
    close,
  };
}

export interface OutsideOptions {
  log: (line: string) => void;
  // The scope of the channel that hosts it. Defaults to actions-tunnel.
  scope?: string;
  // The local ports to listen on, by service, where a service is not to have any free one.
  ports?: Record<string, number>;
  // Answers the challenges of the gate for a service, such as with an ssh signature.
  answer: (service: string) => Answer;
}

// Joins a channel from outside its run, as a person on a laptop does. It has no key of the run and no OIDC token, so
// the caller says how it proves itself, and the channel must speak TLS for that to be tied to its certificate. It joins
// every service, each on a local port of its own or the one that ports gives.
export async function joinOutside(channel: ChannelEndpoint, options: OutsideOptions): Promise<JoinedChannel> {
  const { log, scope = DEFAULT_SCOPE, ports = {}, answer } = options;
  checkScope(scope);
  for (const name of Object.keys(ports)) wantedServices(channel, [name]);
  if (channel.cert === undefined) {
    throw new Error('The host publishes no certificate, so there is nothing for a signature to be tied to.');
  }
  return openPassages(channel, channel.services, answer, { log, scope, ports });
}
