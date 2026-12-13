import { describe, expect, it } from 'vitest';
import { message, sleep } from '../src/client.js';

describe('message', () => {
  it('takes the message of an error and the text of anything else', () => {
    expect(message(new Error('Broken.'))).toBe('Broken.');
    expect(message('plain')).toBe('plain');
    expect(message(7)).toBe('7');
  });
});

describe('sleep', () => {
  it('waits for about as long as it is told', async () => {
    const started = Date.now();
    await sleep(20);
    expect(Date.now() - started).toBeGreaterThanOrEqual(15);
  });
});
