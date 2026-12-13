// Checks that the echo service answers through the join action: it connects to the local port in the PORT environment
// variable, reads the banner, sends a line and checks the answer. It fails with the reason when anything differs.
import { connect } from 'node:net';

const port = Number(process.env.PORT);
const line = `hello from ${process.env.RUNNER_OS}`;
const expected = ['echo ready', `echo: ${line}`];
const socket = connect(port, '127.0.0.1');
socket.setEncoding('utf8');
let received = '';
const timer = setTimeout(() => fail(`Timed out after reading ${JSON.stringify(received)}.`), 30_000);

function fail(reason) {
  console.error(`The echo service did not answer as expected: ${reason}`);
  process.exit(1);
}

socket.on('error', (error) => fail(error.message));
socket.on('close', () => fail(`The connection closed after reading ${JSON.stringify(received)}.`));
socket.on('data', (chunk) => {
  const before = received.split('\n').length;
  received += chunk;
  if (before === 1 && received.includes('\n')) socket.write(`${line}\n`);
  const lines = received.split('\n');
  if (lines.length > 2) {
    clearTimeout(timer);
    if (lines[0] !== expected[0] || lines[1] !== expected[1]) fail(`Read ${JSON.stringify(lines.slice(0, 2))}.`);
    console.log(`The echo service answered "${lines[1]}" through port ${port}.`);
    socket.removeAllListeners('close');
    socket.destroy();
  }
});
