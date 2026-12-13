import { describe, expect, it } from 'vitest';
import * as entry from '../src/index.ts';

describe('the entry point', () => {
  it('exports the channel, the lifecycle of a channel that outlives its step, the endpoint helpers, the inputs, the scope and the tunnels', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'DEFAULT_SCOPE',
      'HostFailedError',
      'TUNNELS',
      'actionsKeyCache',
      'checkScope',
      'discoverChannelEndpoint',
      'filesOf',
      'finishHost',
      'finishJoin',
      'hostChannel',
      'joinChannel',
      'joinOutside',
      'parseAllow',
      'parseAuth',
      'parseChannelEndpoint',
      'parseEncrypt',
      'parseTunnel',
      'pollInterval',
      'publishChannelEndpoint',
      'publishFailure',
      'publishRelease',
      'serveHost',
      'serveJoin',
      'sshAnswer',
      'startHost',
      'startJoin',
    ]);
    expect(entry.DEFAULT_SCOPE).toBe('actions-tunnel');
  });
});
