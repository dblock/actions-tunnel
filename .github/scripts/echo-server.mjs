// A tiny TCP service for the Test workflow: it says `echo ready` when a client connects, and answers each line with the
// same line prefixed by `echo: `. It listens on the port in its first argument.
import { createServer } from 'node:net';

const port = Number(process.argv[2]);
createServer((socket) => {
  socket.on('error', () => undefined);
  socket.write('echo ready\n');
  let buffer = '';
  socket.on('data', (chunk) => {
    buffer += chunk.toString();
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      socket.write(`echo: ${buffer.slice(0, end)}\n`);
      buffer = buffer.slice(end + 1);
    }
  });
}).listen(port, '127.0.0.1', () => console.log(`The echo service listens on port ${port}.`));
