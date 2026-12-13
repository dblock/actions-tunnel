import { spawn } from 'node:child_process';
import type { Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ask } from '../../demo/socket/client.mjs';
import { clientsOf, reply } from '../../demo/socket/protocol.mjs';
import { createServer } from '../../demo/socket/server.mjs';

describe('the socket demo protocol', () => {
  it('lists the sorted systems in an answer', () => {
    expect(reply('hello macOS', new Set(['macOS', 'Linux']))).toBe('echo: hello macOS (clients: Linux, macOS)');
    expect(reply('anything', new Set())).toBe('echo: anything (clients: )');
  });

  it('reads the systems back from an answer', () => {
    expect(clientsOf('echo: hello macOS (clients: Linux, macOS)')).toEqual(['Linux', 'macOS']);
    expect(clientsOf('echo: x (clients: )')).toEqual([]);
    expect(clientsOf('something else')).toEqual([]);
  });
});

describe('the socket demo service', () => {
  let server: Server | undefined;
  afterEach(() => server?.close());

  async function start(): Promise<number> {
    server = createServer();
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return (server.address() as { port: number }).port;
  }

  it('remembers the systems that said hello, across connections', async () => {
    const port = await start();
    expect(clientsOf(await ask(port, 'hello Linux'))).toEqual(['Linux']);
    expect(clientsOf(await ask(port, 'hello Windows'))).toEqual(['Linux', 'Windows']);
    expect(await ask(port, 'hello Linux')).toBe('echo: hello Linux (clients: Linux, Windows)');
  });

  it('does not remember a line that is not a hello', async () => {
    const port = await start();
    expect(await ask(port, 'goodbye Linux')).toBe('echo: goodbye Linux (clients: )');
  });

  it('answers each of several lines sent at once', async () => {
    const port = await start();
    const { connect } = await import('node:net');
    const socket = connect(port, '127.0.0.1');
    socket.setEncoding('utf8');
    const answers = await new Promise<string>((resolve) => {
      let text = '';
      socket.on('data', (chunk) => {
        text += chunk;
        if (text.split('\n').length > 2) resolve(text);
      });
      socket.write('hello macOS\nhello Linux\n');
    });
    socket.destroy();
    expect(answers).toBe('echo: hello macOS (clients: macOS)\necho: hello Linux (clients: Linux, macOS)\n');
  });

  it('fails to ask a port that nobody listens on', async () => {
    const port = await start();
    server!.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await expect(ask(port, 'hello Linux')).rejects.toThrow();
  });
});

describe('the socket demo scripts as processes', () => {
  it('fail the client with a sentence when the service never hears from the others', async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    // Another system says hello, and this one never gets the third, so it must not pass: it ends with a failure when the
    // server closes under it, instead of waiting out the wait.
    const child = spawn(process.execPath, ['demo/socket/client.mjs'], {
      env: { ...process.env, PORT: String(port), RUNNER_OS: 'Linux' },
    });
    let output = '';
    child.stderr.on('data', (chunk) => (output += chunk));
    await new Promise((resolve) => setTimeout(resolve, 300));
    server.close();
    await new Promise((resolve) => child.on('exit', resolve));
    expect(output).toMatch(/The socket demo failed: /);
  });
});
