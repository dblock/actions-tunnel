import { hostServe } from '../src/actions/host.ts';

await hostServe().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
// The channel is closed, and nothing else keeps the process.
process.exit();
