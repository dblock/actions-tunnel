import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import {
  connect as connectTls,
  createSecureContext,
  createServer as createTlsServer,
  type SecureContext,
  type TLSSocket,
} from 'node:tls';
import { certificateFingerprint, type Certificate } from './certificate.js';
import { emitter, Refusal, type AuthReason, type EventHandler, type Identity } from './events.js';
import { checkScope, checkServiceName, DEFAULT_SCOPE } from './scope.js';
import type { Endpoint } from './client.js';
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
const greetingOf = (scope: string) => `${scope}-gate ${VERSION}`;
const MAX_LINE = 16 * 1024;

// What a verifier knows about the connection besides the answer: the service that the client asked for, the fingerprint
// of the certificate that the gate spoke TLS with, and whether the client showed the client certificate that the gate
// trusts, which is false when the gate asks for none.
export interface VerifyContext {
  service: string;
  fingerprint?: string | undefined;
  authorized: boolean;
}

// Checks an answer to a challenge, throwing an error that says why it is refused, which is a Refusal when it has a
// reason code for the events. It may say who the answer is from.
export type Verify = (answer: string, challenge: string, context: VerifyContext) => Promise<Identity | void>;
// Answers a challenge.
export type Answer = (challenge: string) => Promise<string>;

export interface GateOptions {
  // How long to wait for each line of the handshake.
  timeoutMs?: number;
  log?: (line: string) => void;
  // The certificate and key that the gate speaks TLS with. Without them, it speaks the plain protocol.
  certificate?: Certificate;
  // The only client certificate, in PEM, that the gate lets through the TLS handshake. Without it, any client may go on
  // to the handshake of lines. It needs a certificate to speak TLS with.
  clients?: string;
  // Whether a client that shows no certificate, or another, may go on to the handshake of lines, where an answer that
  // needs the client certificate is refused. It lets in the people who prove themselves by other means. It needs clients.
  optionalClients?: boolean;
  // Called with an auth event for each answer that the gate decides, and with connection events when a connection is let
  // through to a service and when it ends.
  onEvent?: EventHandler;
  // The first word of the greeting, which the passage must have too.
  scope?: string;
}

export interface PassageOptions extends Omit<GateOptions, 'certificate' | 'clients' | 'optionalClients' | 'onEvent'> {
  // The local port to listen on, which is any free one unless given.
  port?: number;
  // The only certificate, in PEM, that the passage trusts the gate to present. Without it, the passage speaks the
  // plain protocol.
  trust?: string;
  // The certificate and key that the passage shows the gate, when the gate asks clients for one.
  identity?: Certificate;
}

export interface Gate {
  port: number;
  close(): void;
}

export interface Passage extends Endpoint {
  // Passes the gate once, throwing the reason when the gate refuses, so that a worker can report it.
  check(): Promise<void>;
  close(): void;
}

interface Line {
  line: string;
  // Bytes that arrived after the line.
  rest: Buffer;
}

// Reads one line from a socket, after any bytes already read from it, leaving it paused, so that what follows can be
// piped elsewhere.
function readLine(socket: Socket, timeoutMs: number, read: Buffer = Buffer.alloc(0)): Promise<Line> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    let settled = false;
    const finish = (outcome: Line | Error) => {
      settled = true;
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('close', onClose);
      socket.pause();
      if (outcome instanceof Error) reject(outcome);
      else resolve(outcome);
    };
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf(10);
      if (end >= 0) {
        finish({ line: buffer.subarray(0, end).toString().replace(/\r$/, ''), rest: buffer.subarray(end + 1) });
      } else if (buffer.length > MAX_LINE) finish(new Error('The handshake line is too long.'));
    };
    const onClose = () => finish(new Error(CLOSED));
    const timer = setTimeout(
      () => finish(new Error(`The handshake took longer than ${timeoutMs / 1000} second(s).`)),
      timeoutMs,
    );
    socket.on('data', onData);
    socket.once('close', onClose);
    onData(read);
    if (settled) return;
    // The other end may have closed while this side was busy, after its last bytes were already read.
    if (socket.destroyed || socket.readableEnded) onClose();
    else socket.resume();
  });
}

// Joins two sockets, so that closing either closes both.
function join(first: Socket, second: Socket, rest: Buffer): void {
  if (rest.length > 0) second.write(rest);
  first.on('close', () => second.destroy());
  second.on('close', () => first.destroy());
  first.pipe(second);
  second.pipe(first);
}

// Opens a socket whose errors close it rather than crash the process, waiting until it connects, and with TLS until the
// certificate has checked out: only the one given is trusted, whatever name the endpoint has, since the certificate
// stands for the host and the tunnel's host is not its name.
async function open(endpoint: Endpoint, sockets: Set<Socket>, context?: SecureContext): Promise<Socket> {
  if (context === undefined) {
    const socket = track(connect(endpoint.port, endpoint.host), sockets);
    await once(socket, 'connect');
    return socket;
  }
  const socket = track(
    connectTls({
      host: endpoint.host,
      port: endpoint.port,
      secureContext: context,
      checkServerIdentity: () => undefined,
    }),
    sockets,
  );
  await once(socket, 'secureConnect').catch((error: unknown) => {
    throw new Error(`Could not open an encrypted connection to the host: ${reason(error)}.`);
  });
  return socket;
}

// The TLS settings of a passage, which it makes once for every connection that it carries, since building them parses
// the certificates and the key each time: only the certificate of the gate is trusted, and the passage shows the one
// that it is given, if any.
interface ClientTls {
  context: SecureContext;
  // Whether the passage shows a certificate of its own.
  identified: boolean;
}

function clientTls(trust: string | undefined, identity: Certificate | undefined): ClientTls | undefined {
  if (trust === undefined) return undefined;
  const context = createSecureContext({
    ca: trust,
    ...(identity ? { cert: identity.cert, key: identity.key } : {}),
    minVersion: 'TLSv1.3',
  });
  return { context, identified: identity !== undefined };
}

// Why a TLS connection failed, in words that say what it means: OpenSSL's say little, and differ between versions.
function reason(error: unknown): string {
  const { code = '', reason: why } = error as NodeJS.ErrnoException & { reason?: string };
  if (/^(DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT|CERT_|UNABLE_TO_)/.test(code)) {
    return "the service's certificate is not the one that the host published, so someone may be in the middle of the connection";
  }
  return (why ?? message(error)).replace(/[.\s]+$/, '');
}

function track(socket: Socket, sockets: Set<Socket>): Socket {
  sockets.add(socket);
  socket.on('error', () => socket.destroy());
  socket.on('close', () => sockets.delete(socket));
  return socket;
}

interface Listening {
  certificate?: Certificate | undefined;
  // The only client certificate that the TLS handshake lets through.
  clients?: string | undefined;
  // Whether a client without that certificate goes on to the handshake of lines.
  optionalClients?: boolean | undefined;
  // How long a client has to finish the TLS handshake, which it need not do before it sends its first line.
  timeoutMs: number;
  // Called with a client that fails the TLS handshake, which no connection then follows.
  refused?: (error: Error) => void;
  // The local port to listen on, which is any free one unless given.
  port?: number | undefined;
}

async function listen(
  handle: (socket: Socket) => void,
  sockets: Set<Socket>,
  { certificate, clients, optionalClients, timeoutMs, refused, port = 0 }: Listening,
): Promise<{ port: number; close(): void }> {
  const connection = (socket: Socket) => handle(track(socket, sockets));
  const server: Server = certificate
    ? createTlsServer(
        {
          cert: certificate.cert,
          key: certificate.key,
          minVersion: 'TLSv1.3',
          handshakeTimeout: timeoutMs,
          ...(clients === undefined ? {} : { requestCert: true, rejectUnauthorized: !optionalClients, ca: clients }),
        },
        connection,
      ).on('tlsClientError', (error, socket) => {
        refused?.(error);
        // With a listener, the server leaves the socket open, so that a client that never starts the handshake would
        // hold it for ever.
        socket.destroy();
      })
    : createServer(connection);
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return {
    port: (server.address() as AddressInfo).port,
    close: () => {
      server.close();
      sockets.forEach((socket) => socket.destroy());
    },
  };
}

// Opens the gate on a local port, in front of the services at targets, which are named.
export async function openGate(
  targets: Record<string, Endpoint>,
  verify: Verify,
  options: GateOptions = {},
): Promise<Gate> {
  const {
    timeoutMs = 10_000,
    log = () => undefined,
    certificate,
    clients,
    optionalClients,
    onEvent,
    scope = DEFAULT_SCOPE,
  } = options;
  const emit = emitter(onEvent);
  if (clients !== undefined && !certificate)
    throw new Error('A gate that checks the certificates of clients must speak TLS.');
  const names = Object.keys(targets).map(checkServiceName);
  if (names.length === 0) throw new Error('A gate needs at least one service.');
  const greeting = greetingOf(checkScope(scope));
  const fingerprint = certificate ? certificateFingerprint(certificate.cert) : undefined;
  const sockets = new Set<Socket>();
  // Reports a refusal of the answer, with what is known of who gave it, and returns the error to throw.
  const refuse = (error: unknown): never => {
    const code: AuthReason = error instanceof Refusal ? error.reason : 'refused';
    const { login, fingerprint } = error instanceof Refusal ? error.who : ({} as Identity);
    emit({
      type: 'auth',
      accepted: false,
      ...(login === undefined ? {} : { login }),
      ...(fingerprint === undefined ? {} : { fingerprint }),
      reason: code,
    });
    throw error;
  };
  const refused = (error: Error) => log(`Refused a connection: ${reason(error)}.`);
  return listen(
    (client) => {
      const challenge = randomBytes(16).toString('hex');
      client.write(`${greeting} ${challenge}\n`);
      readLine(client, timeoutMs)
        .then(async ({ line, rest }) => {
          const space = line.indexOf(' ');
          if (space < 0) {
            refuse(
              new Refusal(
                'The answer must be the name of a service and an answer, with a space between.',
                'malformed-answer',
              ),
            );
          }
          const name = line.slice(0, space);
          // The answer comes first, so that a client that fails it learns nothing about the services.
          const who = await verify(line.slice(space + 1), challenge, {
            service: name,
            fingerprint,
            authorized: (client as TLSSocket).authorized === true,
          }).catch((error: unknown) => {
            return refuse(error);
          });
          const login = who?.login;
          emit({
            type: 'auth',
            accepted: true,
            ...(login === undefined ? {} : { login }),
            ...(who?.fingerprint === undefined ? {} : { fingerprint: who.fingerprint }),
          });
          const target = Object.hasOwn(targets, name) ? targets[name] : undefined;
          if (target === undefined) {
            throw new Error(`The host has no service "${name}"; its services are ${names.join(', ')}.`);
          }
          const service = await open(target, sockets).catch((error: unknown) => {
            throw new Error(`Could not reach the service: ${message(error)}.`);
          });
          client.write('ok\n');
          join(client, service, rest);
          const opened = Date.now();
          const as = login === undefined ? {} : { login };
          emit({ type: 'connection', state: 'open', service: name, ...as });
          client.once('close', () =>
            emit({
              type: 'connection',
              state: 'close',
              service: name,
              ...as,
              durationMs: Date.now() - opened,
              bytesIn: service.bytesWritten,
              bytesOut: service.bytesRead,
            }),
          );
        })
        .catch((error: unknown) => {
          log(`Refused a connection: ${message(error)}`);
          client.end(`refused ${message(error)}\n`);
        });
    },
    sockets,
    { certificate, clients, optionalClients, timeoutMs, refused },
  );
}

// Passes the gate at remote, returning the open socket and any bytes that followed the gate's reply.
async function pass(
  remote: Endpoint,
  service: string,
  answer: Answer,
  timeoutMs: number,
  sockets: Set<Socket>,
  scope: string,
  getTls: () => ClientTls | undefined,
): Promise<Line & { socket: Socket }> {
  const tls = getTls();
  const socket = await open(remote, sockets, tls?.context);
  try {
    const greeting = await readLine(socket, timeoutMs).catch((error: unknown) => {
      // A gate that checks certificates closes the connection of a client that has none, or the wrong one, before any line.
      if (tls !== undefined && message(error) === CLOSED) {
        throw new Error(
          `The host closed the connection before it greeted this worker, which it does when it does not accept the certificate of this job${tls.identified ? '' : ', which has none'}.`,
        );
      }
      throw error;
    });
    const expected = greetingOf(scope);
    if (!greeting.line.startsWith(`${expected} `)) {
      throw new Error(`The host did not greet this worker as a gate of ${scope} version ${VERSION} does.`);
    }
    socket.write(`${service} ${await answer(greeting.line.slice(expected.length + 1))}\n`);
    const reply = await readLine(socket, timeoutMs, greeting.rest);
    if (reply.line.startsWith('refused ')) throw new Error(`The host refused the connection: ${reply.line.slice(8)}`);
    if (reply.line !== 'ok') throw new Error(`The host replied with "${reply.line}" to the handshake.`);
    return { ...reply, socket };
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

// Opens a passage on a local port that carries each connection through the gate at remote, to the service of that name.
export async function openPassage(
  remote: Endpoint,
  service: string,
  answer: Answer,
  options: PassageOptions = {},
): Promise<Passage> {
  const { timeoutMs = 10_000, log = () => undefined, trust, identity, scope = DEFAULT_SCOPE, port } = options;
  checkScope(scope);
  checkServiceName(service);
  const sockets = new Set<Socket>();
  // Made when the first connection needs it, so that settings that OpenSSL refuses fail that connection and not the
  // passage, and kept for the ones after it, since a passage never changes them.
  let tls: ClientTls | undefined;
  const getTls = () => (tls ??= clientTls(trust, identity));
  const server = await listen(
    (local) => {
      // Holds what the client sends until the gate lets the connection through.
      local.pause();
      pass(remote, service, answer, timeoutMs, sockets, scope, getTls)
        .then(({ socket, rest }) => {
          if (rest.length > 0) local.write(rest);
          join(socket, local, Buffer.alloc(0));
          local.resume();
        })
        .catch((error: unknown) => {
          log(message(error));
          local.destroy();
        });
    },
    sockets,
    { timeoutMs, port },
  );
  return {
    host: '127.0.0.1',
    port: server.port,
    check: async () => {
      (await pass(remote, service, answer, timeoutMs, sockets, scope, getTls)).socket.destroy();
    },
    close: server.close,
  };
}
