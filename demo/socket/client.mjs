// Says hello to the shared socket service at the local port in PORT, as the system in RUNNER_OS, and waits until the
// service has heard from all three systems.
import { connect } from 'node:net';
import { waitForAll } from '../share.mjs';
import { clientsOf } from './protocol.mjs';

// Sends one line to the service at the local port and resolves with its answer.
export function ask(port, line) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    socket.setEncoding('utf8');
    socket.setTimeout(15_000, () => socket.destroy(new Error('The service did not answer in 15 seconds.')));
    let answer = '';
    socket.on('error', reject);
    socket.on('connect', () => socket.write(`${line}\n`));
    socket.on('data', (chunk) => {
      answer += chunk;
      if (answer.includes('\n')) {
        socket.destroy();
        resolve(answer.trim());
      }
    });
  });
}

if (import.meta.main) {
  const port = Number(process.env.PORT);
  const line = `hello ${process.env.RUNNER_OS}`;
  try {
    const first = await ask(port, line);
    if (!first.startsWith(`echo: ${line} `)) throw new Error(`The service answered "${first}", not an echo.`);
    const seen = await waitForAll(async () => clientsOf(await ask(port, line)));
    console.log(`The service on port ${port} has heard from ${seen.join(', ')}.`);
  } catch (error) {
    console.error(`The socket demo failed: ${error.message}`);
    process.exit(1);
  }
}
