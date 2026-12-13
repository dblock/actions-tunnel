import { joinServe } from '../actions/join.ts';

// Settles when the channel is closed. A failure is printed to the log that the steps replay, and ends the process with
// an error. The bundle, which build.mjs makes, exits once this settles, since nothing else keeps the process.
export const finished = joinServe().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
