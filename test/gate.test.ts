import { once } from 'node:events';
import { connect, createServer, type AddressInfo, type Server } from 'node:net';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { Endpoint } from '../src/client.js';
import { makeCertificate, type Certificate } from '../src/certificate.js';
import { openGate, openPassage, type Gate, type Passage } from '../src/gate.js';
import { ServiceClient, startService } from './helpers/service.js';

const service = await startService();
const endpoint = service.endpoint;
const other = await startService('other ready');
afterAll(() => Promise.all([service.close(), other.close()]));

const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).forEach((close) => close()));

function track<T extends Gate | Passage>(opened: T): T {
  closers.push(() => opened.close());
  return opened;
}

const local = (port: number): Endpoint => ({ host: '127.0.0.1', port });

// Accepts only the answer derived from its own challenge, as a token issued for that challenge is.
async function gate(
  lines: string[] = [],
  timeoutMs = 2_000,
  target: Endpoint = endpoint,
  certificate?: Certificate,
): Promise<Gate> {
  return track(
    await openGate(
      { main: target },
      async (answer, challenge) => {
        if (answer !== `answer-${challenge}`) throw new Error('Wrong answer.');
      },
      { timeoutMs, log: (line) => lines.push(line), ...(certificate ? { certificate } : {}) },
    ),
  );
}

async function passage(
  remote: Endpoint,
  answer = (challenge: string) => `answer-${challenge}`,
  lines: string[] = [],
  trust?: string,
) {
  return track(
    await openPassage(remote, 'main', async (challenge) => answer(challenge), {
      timeoutMs: 2_000,
      log: (line) => lines.push(line),
      ...(trust === undefined ? {} : { trust }),
    }),
  );
}

// Carries the bytes between a client and a server on, as the tunnel does, and keeps what passed in either direction.
async function tap(target: Endpoint): Promise<{ port: number; seen(): string }> {
  let seen = '';
  const server = createServer((client) => {
    const upstream = connect(target.port, target.host);
    client.on('data', (chunk: Buffer) => {
      seen += chunk.toString('latin1');
      upstream.write(chunk);
    });
    upstream.on('data', (chunk: Buffer) => {
      seen += chunk.toString('latin1');
      client.write(chunk);
    });
    for (const [first, second] of [
      [client, upstream],
      [upstream, client],
    ] as const) {
      first.on('close', () => second.destroy());
      first.on('error', () => second.destroy());
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  closers.push(() => server.close());
  return { port: (server.address() as AddressInfo).port, seen: () => seen };
}

// Sends raw bytes to the gate and returns everything it sends back before closing.
async function raw(port: number, send?: string): Promise<string> {
  const socket = connect(port, '127.0.0.1');
  let received = '';
  socket.on('data', (chunk: Buffer) => (received += chunk.toString()));
  if (send !== undefined) socket.write(send);
  await once(socket, 'close');
  return received;
}

// A server that greets each connection with the given lines, to stand in for something that is not a gate.
async function impostor(lines: string): Promise<Server> {
  const server = createServer((socket) => socket.end(lines));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  closers.push(() => server.close());
  return server;
}

describe('a gate that is told of its connections, and a passage on a port that it is given', () => {
  it('says when a connection is let through and when it ends, and nothing for one that is refused', async () => {
    const events: string[] = [];
    const opened = track(
      await openGate(
        { main: endpoint },
        async (answer) => {
          if (answer !== 'right') throw new Error('Wrong answer.');
        },
        {
          timeoutMs: 2_000,
          onEvent: (event) => {
            if (event.type === 'connection') events.push(event.state);
          },
        },
      ),
    );
    const refused = await passage(local(opened.port), () => 'wrong');
    await expect(refused.check()).rejects.toThrow('Wrong answer.');
    expect(events).toEqual([]);
    const through = await passage(local(opened.port), () => 'right');
    const client = await ServiceClient.open(through, 5_000);
    expect(events).toEqual(['open']);
    client.close();
    await vi.waitFor(() => expect(events).toEqual(['open', 'close']));
  });

  it('listens on the port that it is given, and fails when that port is in use', async () => {
    const opened = await gate();
    const free = await startService();
    const { port } = free;
    await free.close();
    const listening = track(
      await openPassage(local(opened.port), 'main', async (challenge) => `answer-${challenge}`, {
        port,
        timeoutMs: 2_000,
      }),
    );
    expect(listening.port).toBe(port);
    await listening.check();
    await expect(openPassage(local(opened.port), 'main', async () => '', { port })).rejects.toThrow(/EADDRINUSE/);
  });
});

describe('openGate and openPassage', () => {
  it('carry the protocol of the service once the answer checks out', async () => {
    const opened = await gate();
    const through = await passage(local(opened.port));
    await through.check();
    const client = await ServiceClient.open(through, 5_000);
    try {
      expect(await client.ask('a')).toBe('echo: a');
      expect(await client.ask('b')).toBe('echo: b');
    } finally {
      client.close();
    }
  });

  it('refuse a wrong answer and say why', async () => {
    const gateLines: string[] = [];
    const passageLines: string[] = [];
    const opened = await gate(gateLines);
    const through = await passage(local(opened.port), () => 'guess', passageLines);
    await expect(through.check()).rejects.toThrow('The host refused the connection: Wrong answer.');
    expect(gateLines).toEqual(['Refused a connection: Wrong answer.']);

    // A client of the passage is cut off rather than left waiting.
    await raw(through.port);
    expect(passageLines).toEqual(['The host refused the connection: Wrong answer.']);
  });

  it('refuse a client that speaks the protocol of the service without answering', async () => {
    const opened = await gate();
    const received = await raw(opened.port, 'main ping\n');
    expect(received).toMatch(/^actions-tunnel-gate 3 [0-9a-f]{32}\nrefused Wrong answer\.\n$/);
  });

  it('refuse a client that does not answer in time or sends too much', async () => {
    const opened = await gate([], 50);
    expect(await raw(opened.port)).toMatch(/refused The handshake took longer than 0.05 second\(s\)\.\n$/);
    expect(await raw(opened.port, 'x'.repeat(20_000))).toMatch(/refused The handshake line is too long\.\n$/);
  });

  it('refuse when the service cannot be reached', async () => {
    const closed = await impostor('');
    const port = (closed.address() as AddressInfo).port;
    closed.close();
    const opened = await gate([], 2_000, local(port));
    const through = await passage(local(opened.port));
    await expect(through.check()).rejects.toThrow(
      /^The host refused the connection: Could not reach the service: .+\.$/,
    );
  });

  it('fail against something that is not a gate', async () => {
    const other = await impostor('hello\n');
    await expect((await passage(local((other.address() as AddressInfo).port))).check()).rejects.toThrow(
      'The host did not greet this worker as a gate of actions-tunnel version 3 does.',
    );
    const odd = await impostor('actions-tunnel-gate 3 abc\nmaybe\n');
    await expect((await passage(local((odd.address() as AddressInfo).port))).check()).rejects.toThrow(
      'The host replied with "maybe" to the handshake.',
    );
    const silent = await impostor('');
    await expect((await passage(local((silent.address() as AddressInfo).port))).check()).rejects.toThrow(
      'The connection closed during the handshake.',
    );
  });

  it('pass on bytes that arrive together with the handshake', async () => {
    const opened = await gate();
    const socket = connect(opened.port, '127.0.0.1');
    let received = '';
    socket.on('data', (chunk: Buffer) => (received += chunk.toString()));
    await once(socket, 'data');
    const challenge = received.trim().split(' ')[2];
    socket.write(`main answer-${challenge}\nping\n`);
    await vi.waitFor(() => expect(received).toMatch(/\nok\nservice ready\necho: ping\n$/));
    socket.destroy();

    const early = await impostor('actions-tunnel-gate 3 abc\nok\nearly\n');
    const through = await passage(local((early.address() as AddressInfo).port));
    expect(await raw(through.port)).toBe('early\n');
  });

  it('fail when the gate closes before replying', async () => {
    const closing = await impostor('actions-tunnel-gate 3 abc\n');
    await expect((await passage(local((closing.address() as AddressInfo).port))).check()).rejects.toThrow(
      'The connection closed during the handshake.',
    );
  });

  it('work without options', async () => {
    const opened = track(
      await openGate({ main: endpoint }, async (answer) => {
        if (answer === 'no') throw new Error('No.');
      }),
    );
    await track(await openPassage(local(opened.port), 'main', async () => 'yes')).check();
    expect(await raw(opened.port, 'main no\n')).toMatch(/refused No\.\n$/);
    const refused = track(await openPassage(local(opened.port), 'main', async () => 'no'));
    expect(await raw(refused.port)).toBe('');
  });

  it('close open connections when closed', async () => {
    const opened = await gate();
    const socket = connect(opened.port, '127.0.0.1');
    await once(socket, 'data');
    opened.close();
    await once(socket, 'close');
  });
});

describe('openGate and openPassage with a certificate', () => {
  // Talks to the service through a passage and a gate with a tap between them, and returns what the tap saw.
  async function carried(certificate?: Certificate): Promise<string> {
    const opened = await gate([], 2_000, endpoint, certificate);
    const wire = await tap(local(opened.port));
    const through = await passage(local(wire.port), undefined, [], certificate?.cert);
    await through.check();
    const client = await ServiceClient.open(through, 5_000);
    try {
      expect(await client.ask('private-task-name')).toBe('echo: private-task-name');
    } finally {
      client.close();
    }
    return wire.seen();
  }

  it('carry the protocol of the service so that the tunnel cannot read it', async () => {
    const plain = await carried();
    expect(plain).toContain('private-task-name');
    expect(plain).toContain('actions-tunnel-gate 3');

    const private_ = await carried(await makeCertificate());
    expect(private_.length).toBeGreaterThan(0);
    expect(private_).not.toContain('private-task-name');
    expect(private_).not.toContain('actions-tunnel-gate');
  });

  it('refuse a gate whose certificate is not the one that the passage trusts', async () => {
    const lines: string[] = [];
    const opened = await gate(lines, 2_000, endpoint, await makeCertificate());
    const through = await passage(local(opened.port), undefined, [], (await makeCertificate()).cert);
    await expect(through.check()).rejects.toThrow(
      "Could not open an encrypted connection to the host: the service's certificate is not the one that the host published, so someone may be in the middle of the connection.",
    );
    await vi.waitFor(() => expect(lines).toEqual([expect.stringMatching(/^Refused a connection: .+\.$/)]));
  });

  it('carry many connections through one passage over TLS, each through the gate again', async () => {
    const lines: string[] = [];
    const certificate = await makeCertificate();
    const opened = await gate(lines, 2_000, endpoint, certificate);
    const through = await passage(local(opened.port), undefined, [], certificate.cert);
    for (let count = 0; count < 3; count++) await through.check();
    const clients = await Promise.all([1, 2, 3].map(() => ServiceClient.open(through)));
    expect(await Promise.all(clients.map((client, index) => client.ask(`line ${index}`)))).toEqual([
      'echo: line 0',
      'echo: line 1',
      'echo: line 2',
    ]);
    clients.forEach((client) => client.close());
    expect(lines).toEqual([]);
  });

  it('open a passage whose certificate OpenSSL refuses, and fail each connection with the reason', async () => {
    const lines: string[] = [];
    const bad = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n';
    const opened = await gate(lines, 2_000, endpoint, await makeCertificate());
    const through = await passage(local(opened.port), undefined, [], bad);
    await expect(through.check()).rejects.toThrow();
    await expect(through.check()).rejects.toThrow();
  });

  it('refuse a client that does not speak TLS, without a greeting', async () => {
    const lines: string[] = [];
    const opened = await gate(lines, 200, endpoint, await makeCertificate());
    expect(await raw(opened.port, 'hello\n')).toBe('');
    await expect((await passage(local(opened.port))).check()).rejects.toThrow(
      'The connection closed during the handshake.',
    );
    await vi.waitFor(() => expect(lines).toHaveLength(2));
    expect(lines).toEqual([
      'Refused a connection: wrong version number.',
      'Refused a connection: TLS handshake timeout.',
    ]);
  });

  it('fail against a gate that does not speak TLS', async () => {
    const opened = await gate();
    const through = await passage(local(opened.port), undefined, [], (await makeCertificate()).cert);
    const error = await through.check().catch((caught: Error) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('Could not open an encrypted connection to the host: wrong version number.');
  });
});

describe('openGate and openPassage with a scope', () => {
  async function scoped(gateScope?: string, passageScope?: string) {
    const opened = await track(
      await openGate(
        { main: endpoint },
        async (answer, challenge) => {
          if (answer !== `answer-${challenge}`) throw new Error('Wrong answer.');
        },
        { timeoutMs: 2_000, ...(gateScope ? { scope: gateScope } : {}) },
      ),
    );
    return track(
      await openPassage(local(opened.port), 'main', async (challenge) => `answer-${challenge}`, {
        timeoutMs: 2_000,
        ...(passageScope ? { scope: passageScope } : {}),
      }),
    );
  }

  it('greets with the scope, and a passage with the same scope gets through', async () => {
    const opened = await track(
      await openGate({ main: endpoint }, async () => undefined, { timeoutMs: 2_000, scope: 'cache' }),
    );
    expect(await raw(opened.port, '')).toMatch(/^cache-gate 3 [0-9a-f]{32}\n/);
    await expect((await scoped('cache', 'cache')).check()).resolves.toBeUndefined();
  });

  it('refuses a gate of another scope, and says which it expected', async () => {
    await expect((await scoped('cache')).check()).rejects.toThrow(
      'The host did not greet this worker as a gate of actions-tunnel version 3 does.',
    );
    await expect((await scoped(undefined, 'cache')).check()).rejects.toThrow(
      'The host did not greet this worker as a gate of cache version 3 does.',
    );
  });

  it('rejects a scope that is not lower case words joined by hyphens', async () => {
    await expect(openGate({ main: endpoint }, async () => undefined, { scope: 'Bad Scope' })).rejects.toThrow(
      'The scope of a channel must be lower case words joined by hyphens, not "Bad Scope".',
    );
    await expect(openPassage(endpoint, 'main', async () => '', { scope: 'x y' })).rejects.toThrow('not "x y"');
  });
});

describe('openGate and openPassage with several services', () => {
  const verify = async (answer: string, challenge: string) => {
    if (answer !== `answer-${challenge}`) throw new Error('Wrong answer.');
  };
  const both = () => openGate({ main: endpoint, other: other.endpoint }, verify, { timeoutMs: 2_000 });

  it('carry each connection to the service that it names, and tell them apart', async () => {
    const opened = track(await both());
    const first = track(await openPassage(local(opened.port), 'main', async (c) => `answer-${c}`));
    const second = track(await openPassage(local(opened.port), 'other', async (c) => `answer-${c}`));
    const fromFirst = await ServiceClient.open(first, 5_000);
    const fromSecond = await ServiceClient.open(second, 5_000, 'other ready');
    try {
      expect(await fromFirst.ask('a')).toBe('echo: a');
      expect(await fromSecond.ask('b')).toBe('echo: b');
    } finally {
      fromFirst.close();
      fromSecond.close();
    }
  });

  it('refuse a service that does not exist after the answer checks out, and list the ones that do', async () => {
    const opened = track(await both());
    const through = track(await openPassage(local(opened.port), 'missing', async (c) => `answer-${c}`));
    await expect(through.check()).rejects.toThrow(
      'The host refused the connection: The host has no service "missing"; its services are main, other.',
    );
  });

  it('tell a client that fails the answer nothing about the services', async () => {
    const lines: string[] = [];
    const opened = track(
      await openGate({ main: endpoint, other: other.endpoint }, verify, { log: (l) => lines.push(l) }),
    );
    for (const name of ['main', 'missing', 'constructor']) {
      const received = await raw(opened.port, `${name} guess\n`);
      expect(received).toMatch(/\nrefused Wrong answer\.\n$/);
      expect(received).not.toMatch(/services|other/);
    }
    expect(lines).toEqual(Array(3).fill('Refused a connection: Wrong answer.'));
  });

  it('do not take a name that the objects of JavaScript have for a service', async () => {
    const opened = track(await both());
    const through = track(await openPassage(local(opened.port), 'constructor', async (c) => `answer-${c}`));
    await expect(through.check()).rejects.toThrow(
      'The host has no service "constructor"; its services are main, other.',
    );
  });

  it('refuse an answer line that holds no service name', async () => {
    const opened = track(await both());
    expect(await raw(opened.port, 'answer\n')).toMatch(
      /\nrefused The answer must be the name of a service and an answer, with a space between\.\n$/,
    );
  });

  it('need at least one service, and names that fit on a line', async () => {
    await expect(openGate({}, verify)).rejects.toThrow('A gate needs at least one service.');
    await expect(openGate({ 'Bad Name': endpoint }, verify)).rejects.toThrow(
      'The name of a service must be lower case letters and digits joined by hyphens, not "Bad Name".',
    );
    await expect(openPassage(endpoint, 'a b', async () => '')).rejects.toThrow('not "a b"');
  });
});
