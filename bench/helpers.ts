import { once } from 'node:events';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { BenchFnOptions, BenchRegistration, BenchRunOptions } from 'vitest';
import { hostChannel, joinChannel, type HostedChannel, type JoinedChannel } from '../src/channel.js';
import type { Endpoint } from '../src/client.js';
import { discoverChannelEndpoint, parseChannelEndpoint, type Auth } from '../src/endpoint.js';
import type { TunnelKind } from '../src/tunnels/index.js';
import { MemoryArtifacts } from '../test/helpers/artifacts.js';
import { MemoryCache } from '../test/helpers/memory-cache.js';

// BENCH_QUICK=1 runs each benchmark a few times, to check that the benchmarks work and to give a rough table.
export const quick = process.env.BENCH_QUICK === '1';

// How long and how often each benchmark runs, in tinybench's terms: at least this many iterations, and at least this
// many milliseconds, after a warm-up.
export const runOptions: BenchRunOptions = quick
  ? { time: 0, iterations: 3, warmupTime: 0, warmupIterations: 1 }
  : { time: 1_000, iterations: 10, warmupTime: 200, warmupIterations: 3 };

// Each connection leaves closed sockets behind for a while, and the system has only a few tens of thousands of ports
// for them, so the benchmarks that open many connections run a fixed number of times instead of for a time.
export const fixedRuns = (runs: number): BenchRunOptions =>
  quick
    ? { time: 0, iterations: 3, warmupTime: 0, warmupIterations: 1 }
    : { time: 0, iterations: runs, warmupTime: 0, warmupIterations: Math.ceil(runs / 10) };

// The same inputs in every run: a small seeded generator, mulberry32, fills the payloads.
export function seeded(size: number, seed = 20_240_601): Buffer {
  const bytes = Buffer.allocUnsafe(size);
  let state = seed >>> 0;
  for (let offset = 0; offset < size; offset += 4) {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    const word = (value ^ (value >>> 14)) >>> 0;
    for (let index = 0; index < 4 && offset + index < size; index++)
      bytes[offset + index] = (word >>> (index * 8)) & 0xff;
  }
  return bytes;
}

// A benchmark that sets something up once, checks that it works, and times what it returns.
export interface Scenario {
  // Throws when the scenario does not produce the expected result, so that broken behavior is never timed.
  check(): Promise<void>;
  run(): Promise<void>;
  close(): Promise<void>;
}

type Bench = <Name extends string>(
  name: Name,
  options: BenchFnOptions,
  fn: () => Promise<void>,
) => BenchRegistration<Name>;

// Closed connections linger for a while, as TIME_WAIT sockets, and macOS has ports for only about 16,000 of them at a
// time, which a benchmark of hundreds of connections can use up. When settle is true, the benchmark waits for the
// sockets of the one before to go, on macOS, and the quick profile never waits.
const SETTLE_MS = process.platform === 'darwin' && !quick ? 35_000 : 0;

export function scenario<Name extends string>(
  bench: Bench,
  name: Name,
  setup: () => Promise<Scenario>,
  settle = false,
): BenchRegistration<Name> {
  let current: Scenario | undefined;
  let waited = false;
  return bench(
    name,
    {
      beforeAll: async () => {
        if (settle && !waited) await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
        waited = true;
        current = await setup();
        await current.check();
      },
      afterAll: async () => {
        await current?.close();
        current = undefined;
      },
    },
    // Declared async, since tinybench takes a function that is not for a synchronous one.
    async () => current!.run(),
  );
}

// A TCP service that sends back what it receives.
export async function startEcho(): Promise<{ port: number; close(): Promise<void> }> {
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    socket.pipe(socket);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise((resolve) => {
        sockets.forEach((socket) => socket.destroy());
        server.close(() => resolve());
      }),
  };
}

export async function connectTo(endpoint: Endpoint): Promise<Socket> {
  const socket = connect(endpoint.port, endpoint.host);
  socket.on('error', () => undefined);
  await once(socket, 'connect');
  return socket;
}

// Sends the payload and reads as many bytes back, throwing when the bytes differ from it, if asked to compare them,
// or when they are too many or too few.
export async function roundTrip(socket: Socket, payload: Buffer, compare: boolean): Promise<void> {
  const received: Buffer[] = [];
  let length = 0;
  await new Promise<void>((resolve, reject) => {
    const onData = (chunk: Buffer) => {
      length += chunk.length;
      if (compare) received.push(chunk);
      if (length >= payload.length)
        finish(length === payload.length ? undefined : new Error('Too many bytes came back.'));
    };
    const onClose = () => finish(new Error('The connection closed before the payload came back.'));
    const finish = (error?: Error) => {
      socket.off('data', onData);
      socket.off('close', onClose);
      if (error) reject(error);
      else resolve();
    };
    socket.on('data', onData);
    socket.once('close', onClose);
    socket.write(payload);
  });
  if (compare && !Buffer.concat(received).equals(payload)) throw new Error('The payload came back changed.');
}

// Reads the first line that a service sends, which is how a client knows that it got through the gate.
export async function readBanner(endpoint: Endpoint): Promise<string> {
  const socket = await connectTo(endpoint);
  try {
    let text = '';
    for await (const chunk of socket) {
      text += (chunk as Buffer).toString();
      const end = text.indexOf('\n');
      if (end >= 0) return text.slice(0, end);
    }
    throw new Error('The connection closed before the banner.');
  } finally {
    socket.destroy();
  }
}

export interface RigOptions {
  auth: Auth;
  encrypt: boolean;
  // The local port of each service, by name.
  services: Record<string, number>;
}

// A host and a worker of one channel on this machine, joined through a tunnel that goes nowhere, so that what the
// benchmarks measure is the gate, the passage and TLS. The cache, the artifacts and the token service are the
// tests' stand-ins and an owned issuer, and none of them leave the machine.
export interface Rig {
  hosted: HostedChannel;
  joined: JoinedChannel;
  // The worker's local address of each service.
  services: Record<string, Endpoint>;
  // Joins again as another worker, which the caller closes.
  join(): Promise<JoinedChannel>;
  close(): Promise<void>;
}

const RUN = { repository_id: '100', run_id: '200', run_attempt: '1' };

// Stands in for GitHub's token service and its keys: it signs a token for each audience that a job asks for.
async function issuer(): Promise<HttpServer> {
  const pair = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'bench', alg: 'RS256' };
  const server = createHttpServer((request, response) => {
    void (async () => {
      const url = new URL(request.url!, 'http://127.0.0.1');
      response.setHeader('Content-Type', 'application/json');
      if (url.pathname === '/.well-known/jwks') return response.end(JSON.stringify({ keys: [jwk] }));
      const value = await new SignJWT(RUN)
        .setProtectedHeader({ alg: 'RS256', kid: 'bench' })
        .setIssuer(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
        .setAudience(url.searchParams.get('audience')!)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(pair.privateKey);
      response.end(JSON.stringify({ value }));
    })();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

const loopback: TunnelKind = {
  name: 'loopback',
  server: 'localhost',
  open: async (port) => ({ host: '127.0.0.1', port, stop: () => undefined }),
};

// The Actions toolkit prints a workflow command for each token that it gets, which would fill the table.
function muteWorkflowCommands(): () => void {
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) =>
    String(chunk).startsWith('::')
      ? true
      : (write as (...args: unknown[]) => boolean)(chunk, ...rest)) as typeof process.stdout.write;
  return () => {
    process.stdout.write = write;
  };
}

export async function openRig({ auth, encrypt, services }: RigOptions): Promise<Rig> {
  const directories: string[] = [];
  const owned = () => {
    const directory = mkdtempSync(join(tmpdir(), 'actions-tunnel-bench-'));
    directories.push(directory);
    return directory;
  };
  const saved = {
    url: process.env.ACTIONS_ID_TOKEN_REQUEST_URL,
    token: process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
  };
  const restore = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  let tokens: HttpServer | undefined;
  let unmute: (() => void) | undefined;
  if (auth === 'oidc') {
    unmute = muteWorkflowCommands();
    tokens = await issuer();
    process.env.ACTIONS_ID_TOKEN_REQUEST_URL = `http://127.0.0.1:${(tokens.address() as AddressInfo).port}/token?v=1`;
    process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN = 'runtime';
  }
  const workspace = owned();
  const cache = new MemoryCache(workspace);
  const artifacts = new MemoryArtifacts();
  const hosted = hostChannel({
    id: 'bench',
    auth,
    encrypt,
    tunnel: { kind: loopback, server: 'localhost' },
    services,
    keyCache: cache,
    cacheAvailable: true,
    log: () => undefined,
    warn: () => undefined,
    hide: () => undefined,
    env: process.env,
    workspace,
    artifacts: artifacts.client(),
  });
  await hosted.opened;
  await hosted.publish();
  const published = await discoverChannelEndpoint(
    'bench',
    5_000,
    10,
    () => undefined,
    parseChannelEndpoint,
    artifacts.client(),
  );
  const joinAgain = () => {
    const elsewhere = owned();
    return joinChannel(published, {
      id: 'bench',
      keyCache: cache.in(elsewhere),
      log: () => undefined,
      hide: () => undefined,
      workspace: elsewhere,
    });
  };
  const joined = await joinAgain();
  return {
    hosted,
    joined,
    join: joinAgain,
    services: joined.services,
    close: async () => {
      joined.close();
      await hosted.close();
      unmute?.();
      tokens?.close();
      tokens?.closeAllConnections();
      restore('ACTIONS_ID_TOKEN_REQUEST_URL', saved.url);
      restore('ACTIONS_ID_TOKEN_REQUEST_TOKEN', saved.token);
      for (const directory of directories) rmSync(directory, { recursive: true, force: true });
    },
  };
}

// The names that the benchmarks give their services, in a stable order.
export const serviceNames = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `service-${index + 1}`);

export const KIB = 1024;
export const MIB = 1024 * KIB;
