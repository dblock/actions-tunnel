// A tiny TCP service: `node demo/socket/server.mjs <port>`. It answers each line, and remembers the systems that said
// `hello <system>`, in the answers to every client.
import { createServer as listen } from 'node:net';
import { reply } from './protocol.mjs';

export function createServer() {
  const clients = new Set();
  return listen((socket) => {
    socket.on('error', () => undefined);
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        const name = /^hello (\w+)$/.exec(line)?.[1];
        if (name) clients.add(name);
        socket.write(`${reply(line, clients)}\n`);
      }
    });
  });
}

if (import.meta.main) {
  const port = Number(process.argv[2]);
  createServer().listen(port, '127.0.0.1', () => console.log(`The demo service listens on port ${port}.`));
}
