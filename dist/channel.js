import * as actionsCache from '@actions/cache';
import { message } from './client.js';
import { makeCertificate } from './certificate.js';
import { publishChannelEndpoint } from './endpoint.js';
import { openGate, openPassage } from './gate.js';
import { certificateAnswer, certificateVerifier, restoreKey, saveKey, secretLines } from './key.js';
import { checkScope, checkServiceName, DEFAULT_SCOPE } from './scope.js';
import { audience, gated, requestToken, runClaims, verifier } from './oidc.js';
import { cachedKeys, checkLogin, githubKeys, sshVerifier, withSsh } from './ssh.js';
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
export const actionsKeyCache = {
    restore: (paths, key) => actionsCache.restoreCache(paths, key, [], {}, true),
    save: (paths, key) => actionsCache.saveCache(paths, key, {}, true),
};
// Hosts a channel in front of the services on local ports. It starts opening at once, and it throws at once when the
// run cannot be gated as auth asks, before the service starts.
export function hostChannel(options) {
    const { id, encrypt, tunnel, services, keyCache, log, warn, hide, env = process.env } = options;
    const { time = (_phase, work) => work, workspace, tunnelTimeoutMs = 60_000, scope = DEFAULT_SCOPE } = options;
    checkScope(scope);
    const names = Object.keys(services).map(checkServiceName);
    if (names.length === 0)
        throw new Error('A channel needs at least one service.');
    const auth = gated(options.auth, warn, env, options.cacheAvailable);
    if (auth === 'key' && !encrypt) {
        throw new Error('Workers prove themselves with a certificate when auth is key, which takes TLS, so the host runs nothing rather than send the traffic in the clear; set encrypt to true, or auth to oidc or none.');
    }
    const allow = [...new Set((options.allow ?? []).map(checkLogin))];
    if (allow.length > 0 && (auth === 'none' || !encrypt)) {
        throw new Error("The allowed logins prove themselves with a signature that is tied to the gate's certificate, which takes TLS, so the host runs nothing rather than send the traffic in the clear; set encrypt to true and auth to auto, oidc or key, or leave allow empty.");
    }
    // Lets in the logins that sign an answer, whatever else the gate asks of the jobs of the run.
    const ssh = allow.length === 0 ? undefined : sshVerifier({ allow, keys: options.sshKeys ?? cachedKeys(githubKeys()), log });
    const accepting = (base) => (ssh === undefined ? base : withSsh(base, ssh));
    // The certificate and key that workers prove themselves with, saved before they hear of the channel.
    const key = auth === 'key'
        ? saveKey(id, keyCache, workspace, scope).then((made) => {
            secretLines(made.key).forEach(hide);
            log('Workers prove that they belong to this run with a key that the host saved in the Actions cache.');
            return made;
        })
        : undefined;
    key?.catch(() => undefined);
    // With auth none, the gate still routes by name, and lets every connection in.
    const answer = auth === 'oidc' ? (challenge) => requestToken(audience(challenge, scope)) : key ? certificateAnswer : noneAnswer;
    // The gate speaks TLS with a certificate made for this run. Without a gate, there is nothing to speak it.
    const encrypted = auth !== 'none' && encrypt;
    const certificate = encrypted ? makeCertificate(new Date(), scope) : undefined;
    certificate?.catch(() => undefined);
    if (auth !== 'none' && !encrypted)
        warn("The service's traffic is not encrypted, since encrypt is false.");
    let gate;
    let tunneled;
    const passages = [];
    const opened = (async () => {
        const made = await certificate;
        const gateOptions = {
            log,
            scope,
            ...(made ? { certificate: made } : {}),
            ...(options.onConnection ? { onConnection: options.onConnection } : {}),
        };
        const targets = Object.fromEntries(names.map((name) => [name, { host: '127.0.0.1', port: services[name] }]));
        if (auth === 'oidc') {
            gate = await openGate(targets, accepting(verifier(runClaims(await requestToken(scope)), undefined, scope)), gateOptions);
        }
        else if (key) {
            gate = await openGate(targets, accepting(certificateVerifier), {
                ...gateOptions,
                clients: (await key).cert,
                optionalClients: ssh !== undefined,
            });
        }
        else {
            gate = await openGate(targets, noneVerifier, gateOptions);
        }
        return (tunneled = await time('tunnel', tunnel.kind.open(gate.port, tunnel.server, tunnelTimeoutMs)));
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
            const reached = {};
            for (const name of names) {
                const passage = await openPassage(address, name, answer, {
                    log,
                    scope,
                    ...(trust === undefined ? {} : { trust }),
                    ...(identity ? { identity } : {}),
                });
                passages.push(passage);
                await passage.check().catch((error) => {
                    throw new Error(`The service "${name}" did not answer through the tunnel: ${message(error)}`);
                });
                reached[name] = { host: passage.host, port: passage.port };
            }
            return reached;
        },
        async publish(extra = {}) {
            await publishChannelEndpoint(id, await opened, auth, names, (await certificate)?.cert, extra, options.artifacts, allow);
        },
        async close() {
            await Promise.allSettled([opened]);
            passages.forEach((passage) => passage.close());
            tunneled?.stop();
            gate?.close();
        },
    };
}
// Accepts every connection, as the gate does when auth is none.
const noneVerifier = () => Promise.resolve();
const noneAnswer = () => Promise.resolve('none');
// Joins the channel that the host published. Fails with the gate's reason when it refuses this job, which
// connecting to a passage would hide behind its retries. Each connection to a joined service goes through the gate
// of its own, so the services do not depend on each other.
export async function joinChannel(channel, options) {
    const { id, keyCache, log, hide, workspace, scope = DEFAULT_SCOPE } = options;
    checkScope(scope);
    const wanted = wantedServices(channel, options.services);
    let answer = noneAnswer;
    let identity;
    if (channel.auth === 'oidc') {
        answer = (challenge) => requestToken(audience(challenge, scope));
    }
    else if (channel.auth === 'key') {
        identity = await restoreKey(id, keyCache, { scope, ...(workspace === undefined ? {} : { workspace }) });
        secretLines(identity.key).forEach(hide);
        answer = certificateAnswer;
    }
    return openPassages(channel, wanted, () => answer, { log, scope, ...(identity ? { identity } : {}) });
}
// The names of the services to join, which must be ones that the host published.
function wantedServices(channel, services) {
    const wanted = [...new Set(services ?? channel.services)];
    if (wanted.length === 0)
        throw new Error('A worker must join at least one service.');
    for (const name of wanted) {
        if (!channel.services.includes(name)) {
            throw new Error(`The host publishes no service "${name}"; its services are ${channel.services.join(', ')}.`);
        }
    }
    return wanted;
}
// Opens a passage to each of the services, and checks that the gate lets each one through, closing them all when one
// does not.
async function openPassages(channel, wanted, answerFor, { log, scope, identity, ports = {} }) {
    const passages = [];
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
    }
    catch (error) {
        close();
        throw error;
    }
    return {
        services: Object.fromEntries(wanted.map((name, index) => [name, { host: passages[index].host, port: passages[index].port }])),
        // Passes the gate once through the first service, which a client that must notice a closed tunnel does now and then.
        check: () => passages[0].check(),
        close,
    };
}
// Joins a channel from outside its run, as a person on a laptop does. It has no key of the run and no OIDC token, so
// the caller says how it proves itself, and the channel must speak TLS for that to be tied to its certificate. It joins
// every service, each on a local port of its own or the one that ports gives.
export async function joinOutside(channel, options) {
    const { log, scope = DEFAULT_SCOPE, ports = {}, answer } = options;
    checkScope(scope);
    for (const name of Object.keys(ports))
        wantedServices(channel, [name]);
    if (channel.cert === undefined) {
        throw new Error('The host publishes no certificate, so there is nothing for a signature to be tied to.');
    }
    return openPassages(channel, channel.services, answer, { log, scope, ports });
}
