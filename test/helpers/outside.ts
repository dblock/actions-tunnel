import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostChannel, type HostedChannel, type HostOptions } from '../../src/channel.js';
import { MemoryArtifacts } from './artifacts.js';
import { MemoryCache } from './memory-cache.js';
import type { FakeGithub } from './fake-github.js';

export interface FakeHost {
  channel: HostedChannel;
  artifacts: MemoryArtifacts;
  logs: string[];
  // Puts what the host published into a run of the fake GitHub, as the artifact of that run.
  publishTo(github: FakeGithub, run: number, name?: string): Promise<void>;
}

// A real host in front of the given services, as the host action runs it, with a tunnel that goes nowhere, so that a
// person outside the run connects to its gate over loopback. It has published its endpoint when this returns.
export async function startFakeHost(
  services: Record<string, number>,
  extra: Partial<HostOptions> = {},
  expires?: string,
): Promise<FakeHost> {
  const artifacts = new MemoryArtifacts();
  const logs: string[] = [];
  const workspace = mkdtempSync(join(tmpdir(), 'actions-tunnel-outside-'));
  const channel = hostChannel({
    id: 'tunnel',
    auth: 'key',
    encrypt: true,
    tunnel: {
      server: 'localhost',
      kind: {
        name: 'loopback',
        server: 'localhost',
        open: async (port) => ({ host: '127.0.0.1', port, stop: () => undefined }),
      },
    },
    services,
    keyCache: new MemoryCache(workspace),
    cacheAvailable: true,
    log: (line) => logs.push(line),
    warn: (line) => logs.push(line),
    hide: () => undefined,
    env: {},
    workspace,
    artifacts: artifacts.client(),
    ...extra,
  });
  await channel.publish(expires === undefined ? {} : { expires });
  return {
    channel,
    artifacts,
    logs,
    async publishTo(github, run, name = 'tunnel') {
      const published = [...artifacts.artifacts.get(`${name}-endpoint-1`)!.files.values()][0]!;
      github.addArtifact(run, `${name}-endpoint-1`, published);
    },
  };
}
