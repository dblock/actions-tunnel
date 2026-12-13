import { once } from 'node:events';
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import type { Endpoint } from '../../src/client.js';

export const BANNER = 'service ready';

// A tiny TCP service that the tests put behind a gate: it says its banner, `service ready` unless given another, when a client connects, and answers each
// line with the same line prefixed by `echo: `.
export interface Service {
  endpoint: Endpoint;
  port: number;
  // How many connections it has accepted.
  connections(): number;
  close(): Promise<void>;
}

export async function startService(banner = BANNER): Promise<Service> {
  const sockets = new Set<Socket>();
  let accepted = 0;
  const server: Server = createServer((socket) => {
    accepted += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    socket.write(`${banner}\n`);
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        socket.write(`echo: ${buffer.slice(0, end)}\n`);
        buffer = buffer.slice(end + 1);
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: { host: '127.0.0.1', port },
    port,
    connections: () => accepted,
    close: () =>
      new Promise((resolve) => {
        sockets.forEach((socket) => socket.destroy());
        server.close(() => resolve());
      }),
  };
}

// A client of the service, read a line at a time.
export class ServiceClient {
  private buffer = '';
  private readonly waiting: ((line: string) => void)[] = [];
  private readonly lines: string[] = [];
  private failure: Error | undefined;

  private constructor(private readonly socket: Socket) {
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      let end: number;
      while ((end = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 1);
        const next = this.waiting.shift();
        if (next) next(line);
        else this.lines.push(line);
      }
    });
    socket.on('error', (error) => (this.failure = error));
  }

  // Opens a connection and reads the banner, which is how a test knows that the service answers through the gate.
  static async open(endpoint: Endpoint, timeoutMs = 5_000, expected = BANNER): Promise<ServiceClient> {
    const socket = connect(endpoint.port, endpoint.host);
    await once(socket, 'connect');
    const client = new ServiceClient(socket);
    const banner = await client.read(timeoutMs);
    if (banner !== expected) throw new Error(`Expected the service banner "${expected}", got "${banner}".`);
    return client;
  }

  read(timeoutMs = 5_000): Promise<string> {
    const line = this.lines.shift();
    if (line !== undefined) return Promise.resolve(line);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for a line from the service.')), timeoutMs);
      this.waiting.push((next) => {
        clearTimeout(timer);
        resolve(next);
      });
      this.socket.once('close', () => {
        clearTimeout(timer);
        reject(new Error('The connection closed before a line arrived.'));
      });
    });
  }

  // Sends a line and reads the answer.
  async ask(line: string, timeoutMs = 5_000): Promise<string> {
    this.socket.write(`${line}\n`);
    return this.read(timeoutMs);
  }

  close(): void {
    this.socket.destroy();
  }
}
