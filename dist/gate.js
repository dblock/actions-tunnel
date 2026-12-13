import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { connect as connectTls, createSecureContext, createServer as createTlsServer, } from 'node:tls';
import { certificateFingerprint } from './certificate.js';
import { checkScope, checkServiceName, DEFAULT_SCOPE } from './scope.js';
import { message } from './client.js';
// Anyone who learns the tunnel's address can open a connection through it, so the host puts a gate in front of
// the services. The gate sends a line with a new challenge, reads one line in answer, which names the service that the
// client wants and holds its answer, and passes the connection on to that service only when the answer proves that it
// comes from a job in the same run. Workers connect to a passage on their own runner, which answers the challenge and
// then carries the service's protocol unchanged.
//
// The tunnel is not private: whoever runs it can read and change what passes. So the gate can speak TLS, with the
// certificate that the host made for the run, and the passage then trusts that certificate and no other. The
// handshake and the service's protocol both go inside it, and the tunnel only carries bytes that it cannot read or change.
// The greeting names the protocol and its version, which changes when the handshake changes incompatibly.
const VERSION = 3;
const CLOSED = 'The connection closed during the handshake.';
const greetingOf = (scope) => `${scope}-gate ${VERSION}`;
const MAX_LINE = 16 * 1024;
// Reads one line from a socket, after any bytes already read from it, leaving it paused, so that what follows can be
// piped elsewhere.
function readLine(socket, timeoutMs, read = Buffer.alloc(0)) {
    return new Promise((resolve, reject) => {
        let buffer = Buffer.alloc(0);
        let settled = false;
        const finish = (outcome) => {
            settled = true;
            clearTimeout(timer);
            socket.off('data', onData);
            socket.off('close', onClose);
            socket.pause();
            if (outcome instanceof Error)
                reject(outcome);
            else
                resolve(outcome);
        };
        const onData = (chunk) => {
            buffer = Buffer.concat([buffer, chunk]);
            const end = buffer.indexOf(10);
            if (end >= 0) {
                finish({ line: buffer.subarray(0, end).toString().replace(/\r$/, ''), rest: buffer.subarray(end + 1) });
            }
            else if (buffer.length > MAX_LINE)
                finish(new Error('The handshake line is too long.'));
        };
        const onClose = () => finish(new Error(CLOSED));
        const timer = setTimeout(() => finish(new Error(`The handshake took longer than ${timeoutMs / 1000} second(s).`)), timeoutMs);
        socket.on('data', onData);
        socket.once('close', onClose);
        onData(read);
        if (settled)
            return;
        // The other end may have closed while this side was busy, after its last bytes were already read.
        if (socket.destroyed || socket.readableEnded)
            onClose();
        else
            socket.resume();
    });
}
// Joins two sockets, so that closing either closes both.
function join(first, second, rest) {
    if (rest.length > 0)
        second.write(rest);
    first.on('close', () => second.destroy());
    second.on('close', () => first.destroy());
    first.pipe(second);
    second.pipe(first);
}
// Opens a socket whose errors close it rather than crash the process, waiting until it connects, and with TLS until the
// certificate has checked out: only the one given is trusted, whatever name the endpoint has, since the certificate
// stands for the host and the tunnel's host is not its name.
async function open(endpoint, sockets, context) {
    if (context === undefined) {
        const socket = track(connect(endpoint.port, endpoint.host), sockets);
        await once(socket, 'connect');
        return socket;
    }
    const socket = track(connectTls({
        host: endpoint.host,
        port: endpoint.port,
        secureContext: context,
        checkServerIdentity: () => undefined,
    }), sockets);
    await once(socket, 'secureConnect').catch((error) => {
        throw new Error(`Could not open an encrypted connection to the host: ${reason(error)}.`);
    });
    return socket;
}
function clientTls(trust, identity) {
    if (trust === undefined)
        return undefined;
    const context = createSecureContext({
        ca: trust,
        ...(identity ? { cert: identity.cert, key: identity.key } : {}),
        minVersion: 'TLSv1.3',
    });
    return { context, identified: identity !== undefined };
}
// Why a TLS connection failed, in words that say what it means: OpenSSL's say little, and differ between versions.
function reason(error) {
    const { code = '', reason: why } = error;
    if (/^(DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT|CERT_|UNABLE_TO_)/.test(code)) {
        return "the service's certificate is not the one that the host published, so someone may be in the middle of the connection";
    }
    return (why ?? message(error)).replace(/[.\s]+$/, '');
}
function track(socket, sockets) {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => sockets.delete(socket));
    return socket;
}
async function listen(handle, sockets, { certificate, clients, optionalClients, timeoutMs, refused, port = 0 }) {
    const connection = (socket) => handle(track(socket, sockets));
    const server = certificate
        ? createTlsServer({
            cert: certificate.cert,
            key: certificate.key,
            minVersion: 'TLSv1.3',
            handshakeTimeout: timeoutMs,
            ...(clients === undefined ? {} : { requestCert: true, rejectUnauthorized: !optionalClients, ca: clients }),
        }, connection).on('tlsClientError', (error, socket) => {
            refused?.(error);
            // With a listener, the server leaves the socket open, so that a client that never starts the handshake would
            // hold it for ever.
            socket.destroy();
        })
        : createServer(connection);
    server.listen(port, '127.0.0.1');
    await once(server, 'listening');
    return {
        port: server.address().port,
        close: () => {
            server.close();
            sockets.forEach((socket) => socket.destroy());
        },
    };
}
// Opens the gate on a local port, in front of the services at targets, which are named.
export async function openGate(targets, verify, options = {}) {
    const { timeoutMs = 10_000, log = () => undefined, certificate, clients, optionalClients, onConnection, scope = DEFAULT_SCOPE, } = options;
    if (clients !== undefined && !certificate)
        throw new Error('A gate that checks the certificates of clients must speak TLS.');
    const names = Object.keys(targets).map(checkServiceName);
    if (names.length === 0)
        throw new Error('A gate needs at least one service.');
    const greeting = greetingOf(checkScope(scope));
    const fingerprint = certificate ? certificateFingerprint(certificate.cert) : undefined;
    const sockets = new Set();
    const refused = (error) => log(`Refused a connection: ${reason(error)}.`);
    return listen((client) => {
        const challenge = randomBytes(16).toString('hex');
        client.write(`${greeting} ${challenge}\n`);
        readLine(client, timeoutMs)
            .then(async ({ line, rest }) => {
            const space = line.indexOf(' ');
            if (space < 0)
                throw new Error('The answer must be the name of a service and an answer, with a space between.');
            const name = line.slice(0, space);
            // The answer comes first, so that a client that fails it learns nothing about the services.
            await verify(line.slice(space + 1), challenge, {
                service: name,
                fingerprint,
                authorized: client.authorized === true,
            });
            const target = Object.hasOwn(targets, name) ? targets[name] : undefined;
            if (target === undefined) {
                throw new Error(`The host has no service "${name}"; its services are ${names.join(', ')}.`);
            }
            const service = await open(target, sockets).catch((error) => {
                throw new Error(`Could not reach the service: ${message(error)}.`);
            });
            client.write('ok\n');
            join(client, service, rest);
            onConnection?.('open');
            client.once('close', () => onConnection?.('close'));
        })
            .catch((error) => {
            log(`Refused a connection: ${message(error)}`);
            client.end(`refused ${message(error)}\n`);
        });
    }, sockets, { certificate, clients, optionalClients, timeoutMs, refused });
}
// Passes the gate at remote, returning the open socket and any bytes that followed the gate's reply.
async function pass(remote, service, answer, timeoutMs, sockets, scope, getTls) {
    const tls = getTls();
    const socket = await open(remote, sockets, tls?.context);
    try {
        const greeting = await readLine(socket, timeoutMs).catch((error) => {
            // A gate that checks certificates closes the connection of a client that has none, or the wrong one, before any line.
            if (tls !== undefined && message(error) === CLOSED) {
                throw new Error(`The host closed the connection before it greeted this worker, which it does when it does not accept the certificate of this job${tls.identified ? '' : ', which has none'}.`);
            }
            throw error;
        });
        const expected = greetingOf(scope);
        if (!greeting.line.startsWith(`${expected} `)) {
            throw new Error(`The host did not greet this worker as a gate of ${scope} version ${VERSION} does.`);
        }
        socket.write(`${service} ${await answer(greeting.line.slice(expected.length + 1))}\n`);
        const reply = await readLine(socket, timeoutMs, greeting.rest);
        if (reply.line.startsWith('refused '))
            throw new Error(`The host refused the connection: ${reply.line.slice(8)}`);
        if (reply.line !== 'ok')
            throw new Error(`The host replied with "${reply.line}" to the handshake.`);
        return { ...reply, socket };
    }
    catch (error) {
        socket.destroy();
        throw error;
    }
}
// Opens a passage on a local port that carries each connection through the gate at remote, to the service of that name.
export async function openPassage(remote, service, answer, options = {}) {
    const { timeoutMs = 10_000, log = () => undefined, trust, identity, scope = DEFAULT_SCOPE, port } = options;
    checkScope(scope);
    checkServiceName(service);
    const sockets = new Set();
    // Made when the first connection needs it, so that settings that OpenSSL refuses fail that connection and not the
    // passage, and kept for the ones after it, since a passage never changes them.
    let tls;
    const getTls = () => (tls ??= clientTls(trust, identity));
    const server = await listen((local) => {
        // Holds what the client sends until the gate lets the connection through.
        local.pause();
        pass(remote, service, answer, timeoutMs, sockets, scope, getTls)
            .then(({ socket, rest }) => {
            if (rest.length > 0)
                local.write(rest);
            join(socket, local, Buffer.alloc(0));
            local.resume();
        })
            .catch((error) => {
            log(message(error));
            local.destroy();
        });
    }, sockets, { timeoutMs, port });
    return {
        host: '127.0.0.1',
        port: server.port,
        check: async () => {
            (await pass(remote, service, answer, timeoutMs, sockets, scope, getTls)).socket.destroy();
        },
        close: server.close,
    };
}
