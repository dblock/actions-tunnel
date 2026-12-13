import { joinServe } from '../src/actions/join.ts';

await joinServe().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
// The channel is closed, and nothing else keeps the process.
process.exit();
