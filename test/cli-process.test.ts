import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startFakeGithub, type FakeGithub } from './helpers/fake-github.js';
import { startFakeHost } from './helpers/outside.js';
import { BANNER, ServiceClient, startService } from './helpers/service.js';
import { keyFingerprint } from '../src/ssh.js';
import { hasOpenSsh, keysOf, makeKey, SKIPPED, startAgent, temporaryDirectory, type TestKey } from './helpers/ssh.js';

// Runs the command as the bin file of the package does, as a process of its own, against a fake GitHub on a local port and
// a real host. The sources are bundled for the test, since the unit tests run without the compiled package.
const dir = temporaryDirectory();
const cli = join(dir, 'cli.mjs');
const db = await startService();
const fingerprintOf = (key: TestKey): string => keyFingerprint(Buffer.from(key.line.split(' ')[1]!, 'base64'));

beforeAll(async () => {
  const source = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
  mkdirSync(join(dir, 'entry'));
  const entry = join(dir, 'entry', 'bin.ts');
  // The same two lines as bin/actions-tunnel.mjs, with the source in place of the compiled package.
  writeFileSync(
    entry,
    `import { main } from ${JSON.stringify(source)};\nprocess.exitCode = await main(process.argv.slice(2));\n`,
  );
  await build({
    entryPoints: [entry],
    outfile: cli,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    logLevel: 'silent',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
});

afterAll(async () => {
  await db.close();
  rmSync(dir, { recursive: true, force: true });
});

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

interface Running {
  child: ChildProcessWithoutNullStreams;
  out: string[];
  err: string[];
  exited: Promise<number | null>;
  waitFor(text: string): Promise<void>;
}

// Starts the command with an environment that holds only what it is given, so that nothing of this machine's, such as a
// token of gh, can reach it.
function start(args: string[], env: NodeJS.ProcessEnv): Running {
  const child = spawn(process.execPath, [cli, ...args], { env, stdio: 'pipe' });
  closers.push(() => child.kill());
  const out: string[] = [];
  const err: string[] = [];
  const buffers = { out: '', err: '' };
  const watchers: (() => void)[] = [];
  for (const [stream, lines, key] of [
    [child.stdout, out, 'out'],
    [child.stderr, err, 'err'],
  ] as const) {
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      buffers[key] += chunk;
      const parts = buffers[key].split('\n');
      buffers[key] = parts.pop()!;
      lines.push(...parts);
      watchers.forEach((watcher) => watcher());
    });
  }
  const exited = new Promise<number | null>((resolve) => child.once('close', resolve));
  return {
    child,
    out,
    err,
    exited,
    waitFor: (text) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Timed out waiting for "${text}" in ${JSON.stringify(out)}.`)),
          10_000,
        );
        const check = () => {
          if (out.includes(text)) {
            clearTimeout(timer);
            resolve();
          }
        };
        watchers.push(check);
        check();
      }),
  };
}

const environment = (github: FakeGithub, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  GITHUB_API_URL: github.url,
  GH_TOKEN: 'secret-token',
  ...extra,
});

describe.skipIf(!hasOpenSsh)(`the actions-tunnel process (${SKIPPED})`, () => {
  let alice: TestKey;
  beforeAll(() => {
    alice = makeKey(dir, 'alice');
  });

  async function fakes(allow = ['alice']) {
    const github = await startFakeGithub();
    closers.push(() => github.close());
    github.addRun({ id: 42 });
    const host = await startFakeHost({ db: db.port }, { allow, sshKeys: keysOf({ alice: [alice] }) });
    closers.push(() => host.channel.close());
    await host.publishTo(github, 42);
    return github;
  }

  it('connects to the run, shares the service on a local port, and ends with Ctrl-C', async () => {
    const github = await fakes();
    const running = start(['connect', 'o/r', '--key', alice.file], environment(github));
    await running.waitFor('Press Ctrl-C to disconnect.');
    expect(running.out[0]).toBe('Connected to run 42 of o/r as alice.');
    const port = Number(/^db -> 127\.0\.0\.1:(\d+)$/.exec(running.out[1]!)?.[1]);
    expect(port).toBeGreaterThan(0);
    const client = await ServiceClient.open({ host: '127.0.0.1', port }, 5_000, BANNER);
    try {
      expect(await client.ask('from the process')).toBe('echo: from the process');
    } finally {
      client.close();
    }
    running.child.kill('SIGINT');
    expect(await running.exited).toBe(0);
    expect(running.out.at(-1)).toBe('Disconnected.');
    expect(running.err).toEqual([
      `Signing as alice with the ssh-ed25519 key ${fingerprintOf(alice)} (alice@example.com) from the key file.`,
    ]);
  });

  it('says once which key of ssh-agent signs, for a service or many, without a path or key material', async () => {
    const rsa = makeKey(dir, 'rsa-signer', 'rsa', 'rsa@example.com');
    const github = await startFakeGithub();
    closers.push(() => github.close());
    github.addRun({ id: 42 });
    const host = await startFakeHost(
      { db: db.port, cache: db.port },
      { allow: ['alice'], sshKeys: keysOf({ alice: [rsa] }) },
    );
    closers.push(() => host.channel.close());
    await host.publishTo(github, 42);
    const agent = await startAgent(temporaryDirectory(), [rsa]);
    closers.push(async () => agent.stop());
    const running = start(
      ['connect', 'o/r', '--login', 'alice'],
      environment(github, { SSH_AUTH_SOCK: agent.env.SSH_AUTH_SOCK }),
    );
    await running.waitFor('Press Ctrl-C to disconnect.');
    for (const line of running.out.slice(1, 3)) {
      const port = Number(/:(\d+)$/.exec(line)![1]);
      const client = await ServiceClient.open({ host: '127.0.0.1', port }, 5_000, BANNER);
      expect(await client.ask('hi')).toBe('echo: hi');
      client.close();
    }
    running.child.kill('SIGINT');
    expect(await running.exited).toBe(0);
    expect(running.err).toEqual([
      `Signing as alice with the ssh-rsa key ${fingerprintOf(rsa)} (rsa@example.com) from ssh-agent.`,
    ]);
    const everything = [...running.out, ...running.err].join('\n');
    expect(everything).not.toContain(dir);
    expect(everything).not.toContain('PRIVATE KEY');
    expect(everything).not.toContain(readFileSync(rsa.file, 'utf8').split('\n')[1]!);
  });

  it('listens on the port that it is given for a service', async () => {
    const github = await fakes();
    const probe = await startService();
    const { port } = probe;
    await probe.close();
    const running = start(['connect', 'o/r', '--key', alice.file, '--service', `db=${port}`], environment(github));
    await running.waitFor('Press Ctrl-C to disconnect.');
    expect(running.out[1]).toBe(`db -> 127.0.0.1:${port}`);
    running.child.kill('SIGTERM');
    expect(await running.exited).toBe(0);
  });

  it('prints a sentence and exits with 1 when there is no run in progress, no endpoint, no token or no permission', async () => {
    const github = await startFakeGithub();
    closers.push(() => github.close());
    const attempt = async (args: string[], env: NodeJS.ProcessEnv) => {
      const running = start(args, env);
      return { code: await running.exited, err: running.err, out: running.out };
    };
    expect(await attempt(['connect', 'o/r', '--login', 'alice'], environment(github))).toEqual({
      code: 1,
      err: ['No run of o/r is in progress.'],
      out: [],
    });
    github.addRun({ id: 3 });
    expect((await attempt(['connect', 'o/r', '--login', 'alice'], environment(github))).err).toEqual([
      'No endpoint was published by a host named tunnel in run 3 of o/r; check that its host action runs, and its name input.',
    ]);
    expect(
      (await attempt(['connect', 'o/r', '--login', 'alice'], environment(github, { GH_TOKEN: 'wrong' }))).err,
    ).toEqual(['GitHub did not accept the token; check GH_TOKEN or GITHUB_TOKEN, or run gh auth login.']);
    // With no token, and gh not found on the path.
    expect((await attempt(['connect', 'o/r'], { PATH: dir, GITHUB_API_URL: github.url })).err).toEqual([
      'There is no GitHub token; set GH_TOKEN or GITHUB_TOKEN, or run gh auth login.',
    ]);
  });

  it('says that the host does not allow the login, or does not know the key', async () => {
    const github = await fakes(['bob']);
    const denied = start(['connect', 'o/r', '--key', alice.file], environment(github));
    expect(await denied.exited).toBe(1);
    expect(denied.err).toEqual(['The host of run 42 does not allow alice; it allows bob.']);

    const other = await fakes(['alice']);
    const stranger = makeKey(dir, 'stranger');
    const refused = start(['connect', 'o/r', '--key', stranger.file, '--login', 'alice'], environment(other));
    expect(await refused.exited).toBe(1);
    expect(refused.err[0]).toMatch(
      /^Signing as alice with the ssh-ed25519 key SHA256:\S+ \(stranger@example.com\) from the key file\.$/,
    );
    expect(refused.err[1]).toMatch(/^The host did not accept the ssh key of alice;/);
  });

  it('prints the usage and exits with 2 for a command that it does not know', async () => {
    const github = await startFakeGithub();
    closers.push(() => github.close());
    const running = start(['frobnicate', 'o/r'], environment(github));
    expect(await running.exited).toBe(2);
    expect(running.err).toEqual([
      'The command must be: actions-tunnel connect <owner/repo>. Run actions-tunnel --help for the options.',
    ]);
    const help = start(['--help'], environment(github));
    expect(await help.exited).toBe(0);
    expect(help.out[0]).toBe('Usage: actions-tunnel connect <owner/repo> [options]');
  });
});
