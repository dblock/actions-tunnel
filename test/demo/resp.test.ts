import { createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { connectValkey, encode, parse } from '../../demo/valkey/resp.mjs';

const buffer = (text: string) => Buffer.from(text);

describe('the RESP encoder', () => {
  it('writes a command as an array of bulk strings', () => {
    expect(encode(['PING'])).toBe('*1\r\n$4\r\nPING\r\n');
    expect(encode(['RPUSH', 'list', 3])).toBe('*3\r\n$5\r\nRPUSH\r\n$4\r\nlist\r\n$1\r\n3\r\n');
  });

  it('counts the bytes of a value, not its characters', () => {
    expect(encode(['SET', 'k', 'é'])).toBe('*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$2\r\né\r\n');
  });
});

describe('the RESP parser', () => {
  it('reads simple strings, integers, bulk strings and nulls', () => {
    expect(parse(buffer('+PONG\r\n'))).toEqual(['PONG', 7]);
    expect(parse(buffer(':42\r\n'))).toEqual([42, 5]);
    expect(parse(buffer('$5\r\nhello\r\n'))).toEqual(['hello', 11]);
    expect(parse(buffer('$-1\r\n'))).toEqual([null, 5]);
    expect(parse(buffer('*-1\r\n'))).toEqual([null, 5]);
  });

  it('reads an error reply as an Error value', () => {
    const [value] = parse(buffer('-ERR unknown command\r\n')) ?? [];
    expect(value).toBeInstanceOf(Error);
    expect((value as Error).message).toBe('ERR unknown command');
  });

  it('reads arrays, and the position after them', () => {
    const text = '*2\r\n$1\r\na\r\n:7\r\n+next\r\n';
    expect(parse(buffer(text))).toEqual([['a', 7], 15]);
    expect(parse(buffer(text), 15)).toEqual(['next', text.length]);
    expect(parse(buffer('*0\r\n'))).toEqual([[], 4]);
  });

  it('returns null until a reply is complete', () => {
    expect(parse(buffer(''))).toBeNull();
    expect(parse(buffer('+PON'))).toBeNull();
    expect(parse(buffer('$5\r\nhel'))).toBeNull();
    expect(parse(buffer('$5\r\nhello\r'))).toBeNull();
    expect(parse(buffer('*2\r\n$1\r\na\r\n'))).toBeNull();
  });

  it('rejects a reply of an unknown type', () => {
    expect(() => parse(buffer('?what\r\n'))).toThrow('The server sent a reply of unknown type "?".');
  });
});

describe('the RESP client', () => {
  let server: Server | undefined;
  afterEach(() => server?.close());

  async function serve(answer: (command: string) => string): Promise<number> {
    server = createServer((socket) => {
      socket.on('error', () => undefined);
      socket.on('data', (chunk) => {
        // Answer in two pieces, to show that a reply may arrive in parts.
        const reply = answer(chunk.toString());
        socket.write(reply.slice(0, 3));
        setTimeout(() => socket.write(reply.slice(3)), 5);
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return (server.address() as { port: number }).port;
  }

  it('sends commands and resolves with their replies, in order', async () => {
    const port = await serve((command) =>
      command.includes('PING') ? '+PONG\r\n' : command.includes('LRANGE') ? '*2\r\n$1\r\na\r\n$1\r\nb\r\n' : ':1\r\n',
    );
    const valkey = await connectValkey(port);
    try {
      expect(await valkey.command('PING')).toBe('PONG');
      expect(await valkey.command('INCR', 'counter')).toBe(1);
      expect(await valkey.command('LRANGE', 'list', 0, -1)).toEqual(['a', 'b']);
    } finally {
      valkey.close();
    }
  });

  it('rejects a command that gets an error reply', async () => {
    const port = await serve(() => '-ERR nope\r\n');
    const valkey = await connectValkey(port);
    try {
      await expect(valkey.command('BAD')).rejects.toThrow('ERR nope');
    } finally {
      valkey.close();
    }
  });

  it('rejects a command when the connection resets', async () => {
    server = createServer((socket) => socket.on('data', () => socket.resetAndDestroy()));
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const valkey = await connectValkey((server.address() as { port: number }).port);
    try {
      await expect(valkey.command('PING')).rejects.toThrow();
    } finally {
      valkey.close();
    }
  });

  it('fails to connect to a port that nobody listens on', async () => {
    const port = await serve(() => '+OK\r\n');
    server!.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await expect(connectValkey(port)).rejects.toThrow();
  });
});
