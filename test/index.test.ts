import { describe, expect, it } from 'vitest';
import * as entry from '../src/index.ts';

describe('the entry point', () => {
  it('exports the channel, the endpoint helpers, the inputs, the scope and the tunnels', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'DEFAULT_SCOPE',
      'HostFailedError',
      'TUNNELS',
      'actionsKeyCache',
      'checkScope',
      'discoverChannelEndpoint',
      'hostChannel',
      'joinChannel',
      'parseAuth',
      'parseChannelEndpoint',
      'parseEncrypt',
      'parseTunnel',
      'pollInterval',
      'publishChannelEndpoint',
      'publishFailure',
    ]);
    expect(entry.DEFAULT_SCOPE).toBe('actions-tunnel');
  });
});
