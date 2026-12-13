import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installBore, openBore } from '../src/tunnels/bore.js';
import { ServiceClient, startService } from './helpers/service.js';

// Downloads the real bore release into a temporary tool cache and runs a bore server on this machine, so the tunnel
// carries traffic end to end without depending on bore.pub. The release comes from GitHub, so the test skips when this
// machine cannot download it.
const dir = mkdtempSync(join(tmpdir(), 'actions-tunnel-bore-'));
const saved = { cache: process.env.RUNNER_TOOL_CACHE, temp: process.env.RUNNER_TEMP };
let server: ChildProcess | undefined;

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeAll(() => {
  process.env.RUNNER_TOOL_CACHE = join(dir, 'cache');
  process.env.RUNNER_TEMP = join(dir, 'temp');
});

afterAll(() => {
  server?.kill();
  restore('RUNNER_TOOL_CACHE', saved.cache);
  restore('RUNNER_TEMP', saved.temp);
  rmSync(dir, { recursive: true, force: true });
});

describe('openBore', () => {
  it('downloads bore once and forwards a service through a bore server', { timeout: 120_000 }, async ({ skip }) => {
    const bore = await installBore().catch(() => undefined);
    if (bore === undefined) return skip('The bore release cannot be downloaded without a network.');
    expect(bore).toBe(join(dir, 'cache', 'bore', '0.6.0', process.arch, 'bore'));
    expect(await installBore()).toBe(bore);

    server = spawn(bore, ['server', '--min-port', '41000', '--max-port', '41999'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await new Promise<void>((resolve, reject) => {
      let output = '';
      const listen = (chunk: Buffer) => {
        output += chunk.toString();
        if (output.includes('server listening')) resolve();
      };
      server!.stdout!.on('data', listen);
      server!.stderr!.on('data', listen);
      server!.on('exit', (code) => reject(new Error(`bore server exited with ${code}: ${output}`)));
    });

    const service = await startService();
    const tunnel = await openBore(service.port, 'localhost', 30_000);
    try {
      expect(tunnel.host).toBe('localhost');
      expect(tunnel.port).toBeGreaterThanOrEqual(41000);
      const client = await ServiceClient.open(tunnel, 30_000);
      try {
        expect(await client.ask('through bore')).toBe('echo: through bore');
      } finally {
        client.close();
      }
    } finally {
      tunnel.stop();
      await service.close();
    }
  });
});
