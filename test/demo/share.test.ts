import { describe, expect, it } from 'vitest';
import { expected, isComplete, missing, waitForAll } from '../../demo/share.mjs';

describe('the sharing assertion of the demos', () => {
  it('names the systems that have not written', () => {
    expect(expected).toEqual(['Linux', 'macOS', 'Windows']);
    expect(missing(['Linux'])).toEqual(['macOS', 'Windows']);
    expect(missing([])).toEqual(expected);
  });

  it('is complete only with each system exactly once', () => {
    expect(isComplete(['Windows', 'Linux', 'macOS'])).toBe(true);
    expect(isComplete([])).toBe(false);
    expect(isComplete(['Linux', 'macOS'])).toBe(false);
    expect(isComplete(['Linux', 'Linux', 'macOS'])).toBe(false);
    expect(isComplete(['Linux', 'macOS', 'Windows', 'Windows'])).toBe(false);
  });

  it('waits until the service holds all three systems', async () => {
    const reads = [[], ['Linux'], ['Linux', 'macOS'], ['Linux', 'macOS', 'Windows']];
    let calls = 0;
    const seen = await waitForAll(async () => reads[calls++] ?? [], { interval: 1 });
    expect(seen).toEqual(['Linux', 'macOS', 'Windows']);
    expect(calls).toBe(4);
  });

  it('fails with a sentence when a worker never writes', async () => {
    await expect(waitForAll(async () => ['Linux', 'Windows'], { timeout: 20, interval: 5 })).rejects.toThrow(
      'After 0 seconds, the service had no writes from macOS.',
    );
  });

  it('fails when nothing was written at all', async () => {
    await expect(waitForAll(async () => [], { timeout: 1, interval: 1 })).rejects.toThrow(
      'the service had no writes from Linux, macOS, Windows.',
    );
  });

  it('fails at once on a write that nobody should have made', async () => {
    await expect(waitForAll(async () => ['Linux', 'Plan9'], { timeout: 1000 })).rejects.toThrow(
      'The service holds unexpected writes from Plan9.',
    );
  });
});
