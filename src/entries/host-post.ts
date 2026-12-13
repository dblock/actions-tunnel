import { hostPost } from '../actions/host.ts';
import { run } from '../actions/run.ts';

// Settles when the step is done, which a test waits for. A failure fails the step with its reason.
export const finished = run(hostPost);
