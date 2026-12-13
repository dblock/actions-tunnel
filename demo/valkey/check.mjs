// Shares Valkey at the local port in PORT, as the system in RUNNER_OS: it increments a counter, appends its system to a
// list, and waits until the list holds all three systems and the counter is 3.
import { waitForAll } from '../share.mjs';
import { connectValkey } from './resp.mjs';

export async function shareValkey(port, name) {
  const valkey = await connectValkey(port);
  try {
    const pong = await valkey.command('PING');
    if (pong !== 'PONG') throw new Error(`Valkey answered "${pong}" to PING, not PONG.`);
    await valkey.command('INCR', 'demo:counter');
    await valkey.command('RPUSH', 'demo:systems', name);
    const seen = await waitForAll(() => valkey.command('LRANGE', 'demo:systems', 0, -1));
    const counter = await valkey.command('GET', 'demo:counter');
    if (counter !== '3') throw new Error(`The counter in Valkey is ${counter}, not 3.`);
    console.log(`Valkey on port ${port} holds ${seen.join(', ')} and a counter of ${counter}.`);
  } finally {
    valkey.close();
  }
}

if (import.meta.main) {
  try {
    await shareValkey(Number(process.env.PORT), process.env.RUNNER_OS);
  } catch (error) {
    console.error(`The Valkey demo failed: ${error.message}`);
    process.exit(1);
  }
}
