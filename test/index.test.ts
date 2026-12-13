import { describe, expect, it } from 'vitest';
import * as entry from '../src/index.ts';

describe('the entry point', () => {
  it('loads and names the package', () => {
    expect(entry.name).toBe('actions-tunnel');
  });
});
