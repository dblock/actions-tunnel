// A client for Valkey in about 40 lines, with no dependencies, to show that any TCP client works through the tunnel. It
// speaks RESP, the protocol of the server.
import { connect } from 'node:net';

// A command as a RESP array of bulk strings.
export function encode(args) {
  return `*${args.length}\r\n${args.map((arg) => `$${Buffer.byteLength(String(arg))}\r\n${arg}\r\n`).join('')}`;
}

// The reply at `at` in a buffer, as [value, next position], or null when the reply is not complete yet. An error reply
// is an Error value.
export function parse(buffer, at = 0) {
  const end = buffer.indexOf('\r\n', at);
  if (end < 0) return null;
  const type = String.fromCharCode(buffer[at]);
  const head = buffer.toString('utf8', at + 1, end);
  const next = end + 2;
  if (type === '+') return [head, next];
  if (type === '-') return [new Error(head), next];
  if (type === ':') return [Number(head), next];
  if (type === '$') {
    const size = Number(head);
    if (size < 0) return [null, next];
    return buffer.length < next + size + 2 ? null : [buffer.toString('utf8', next, next + size), next + size + 2];
  }
  if (type === '*') {
    if (Number(head) < 0) return [null, next];
    const items = [];
    let position = next;
    for (let i = 0; i < Number(head); i++) {
      const item = parse(buffer, position);
      if (!item) return null;
      items.push(item[0]);
      position = item[1];
    }
    return [items, position];
  }
  throw new Error(`The server sent a reply of unknown type "${type}".`);
}

// Connects to the server at a local port. `command('INCR', 'counter')` resolves with the reply, or rejects with an error
// reply. Replies come in the order of the commands.
export async function connectValkey(port) {
  const socket = connect(port, '127.0.0.1');
  const waiting = [];
  let buffer = Buffer.alloc(0);
  socket.on('error', (error) => waiting.splice(0).forEach(({ reject }) => reject(error)));
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (let reply; waiting.length > 0 && (reply = parse(buffer)); buffer = buffer.subarray(reply[1])) {
      const { resolve, reject } = waiting.shift();
      if (reply[0] instanceof Error) reject(reply[0]);
      else resolve(reply[0]);
    }
  });
  await new Promise((resolve, reject) => socket.once('connect', resolve).once('error', reject));
  return {
    command: (...args) =>
      new Promise((resolve, reject) => (waiting.push({ resolve, reject }), socket.write(encode(args)))),
    close: () => socket.destroy(),
  };
}
