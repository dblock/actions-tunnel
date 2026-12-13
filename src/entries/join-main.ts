import { fileURLToPath } from 'node:url';
import { joinMain } from '../actions/join.ts';
import { run } from '../actions/run.ts';

// Settles when the step is done, which a test waits for. A failure fails the step with its reason.
export const finished = run(() => joinMain(fileURLToPath(new URL('./serve.mjs', import.meta.url))));
