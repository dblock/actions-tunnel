// What every demo proves: each of the three workers writes its operating system to a shared service, and then waits
// until the service holds the writes of all three. A worker that wrote nothing, or that reached its own copy of the
// service, never sees the others, so it fails.
export const expected = ['Linux', 'macOS', 'Windows'];

// The expected systems that are not in `seen`.
export function missing(seen) {
  return expected.filter((name) => !seen.includes(name));
}

// Whether `seen` holds exactly the expected systems, each once.
export function isComplete(seen) {
  return seen.length === expected.length && missing(seen).length === 0;
}

// Calls `read`, which returns the names that the service holds, until they are complete. It fails with a full sentence
// after `timeout` milliseconds, and when the service holds a name that nobody should have written.
export async function waitForAll(read, { timeout = 900_000, interval = 1000 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const seen = await read();
    if (isComplete(seen)) return seen;
    const unexpected = seen.filter((name) => !expected.includes(name));
    if (unexpected.length > 0) throw new Error(`The service holds unexpected writes from ${unexpected.join(', ')}.`);
    if (Date.now() >= deadline) {
      const seconds = Math.round(timeout / 1000);
      throw new Error(
        `After ${seconds} seconds, the service had no writes from ${missing(seen).join(', ') || 'one worker'}.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}
