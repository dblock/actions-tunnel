import { chmodSync, copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { describeKey, main, USAGE, type Io } from '../src/cli.js';
import { startFakeGithub, type FakeGithub } from './helpers/fake-github.js';
import { startFakeHost } from './helpers/outside.js';
import { BANNER, ServiceClient, startService } from './helpers/service.js';
import { hasOpenSsh, keysOf, makeKey, SKIPPED, startAgent, temporaryDirectory, type TestKey } from './helpers/ssh.js';

const dir = temporaryDirectory();
const db = await startService();
afterAll(async () => {
  await db.close();
  rmSync(dir, { recursive: true, force: true });
});

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

// Runs the command with its own standard output, error and interrupt, and its own clock and environment.
async function run(argv: string[], github?: FakeGithub, extra: Partial<Io> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const controller = new AbortController();
  const done = main(argv, {
    env: { GH_TOKEN: 'secret-token', ...(github ? { GITHUB_API_URL: github.url } : {}) },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    interrupt: controller.signal,
    keepaliveMs: 20,
    ...extra,
  });
  return { out, err, done, interrupt: () => controller.abort() };
}

describe('describeKey', () => {
  it('says which key signs, with the login when it is known', () => {
    const key = { type: 'key', keyType: 'ssh-rsa', fingerprint: 'SHA256:abc', source: 'agent' } as const;
    expect(describeKey(key)).toBe('Signing with the ssh-rsa key SHA256:abc from ssh-agent.');
    expect(describeKey({ ...key, login: 'alice', comment: 'laptop' })).toBe(
      'Signing as alice with the ssh-rsa key SHA256:abc (laptop) from ssh-agent.',
    );
  });
});

describe('the command line', () => {
  it('prints its usage for --help, and for no command with an error code', async () => {
    const help = await run(['--help']);
    expect(await help.done).toBe(0);
    expect(help.out).toEqual([USAGE]);
    const none = await run([]);
    expect(await none.done).toBe(2);
    expect(none.out).toEqual([USAGE]);
    expect(USAGE).toContain('actions-tunnel connect <owner/repo>');
  });

  it.each([
    [['--bogus'], /^Unknown option '--bogus'.*Run actions-tunnel --help for the options\.$/],
    [['connect', 'o/r', '--match', 'alice'], /^Unknown option '--match'.*Run actions-tunnel --help for the options\.$/],
    [['--run'], /Run actions-tunnel --help for the options\.$/],
    [['hello', 'o/r'], /^The command must be: actions-tunnel connect <owner\/repo>\. /],
    [['connect'], /^The command must be: actions-tunnel connect <owner\/repo>\. /],
    [['connect', 'o/r', 'extra'], /^The command must be: actions-tunnel connect <owner\/repo>\. /],
  ])('rejects the arguments %j with a sentence and the code 2', async (argv, sentence) => {
    const result = await run(argv);
    expect(await result.done).toBe(2);
    expect(result.err).toHaveLength(1);
    expect(result.err[0]).toMatch(sentence);
  });

  it.each([
    [['--service', 'db'], 'Option --service must be name=port, such as db=5432, not "db".'],
    [['--service', 'DB=1'], 'Option --service must be name=port, such as db=5432, not "DB=1".'],
    [['--service', 'db=0'], 'Option --service must be name=port, such as db=5432, not "db=0".'],
    [['--service', 'db=65536'], 'Option --service must be name=port, such as db=5432, not "db=65536".'],
    [['--service', 'db=1=2'], 'Option --service must be name=port, such as db=5432, not "db=1=2".'],
    [['--run', 'last'], 'Option --run must be the number of a run, not "last".'],
    [['--run', '1.5'], 'Option --run must be the number of a run, not "1.5".'],
  ])('rejects the options %j with a full sentence', async (options, sentence) => {
    const result = await run(['connect', 'o/r', '--service', 'cache=6379', ...options]);
    expect(await result.done).toBe(1);
    expect(result.err).toEqual([sentence]);
  });

  it('prints to the console unless it is given somewhere else to print', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(await main(['--help'], { interrupt: new AbortController().signal })).toBe(0);
      expect(await main(['--bogus'], { interrupt: new AbortController().signal })).toBe(2);
      expect(log).toHaveBeenCalledWith(USAGE);
      expect(error).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it('says what went wrong when it cannot connect, with the code 1', async () => {
    const github = await startFakeGithub();
    closers.push(() => github.close());
    const result = await run(['connect', 'o/r', '--login', 'alice'], github);
    expect(await result.done).toBe(1);
    expect(result.err).toEqual(['No run of o/r is in progress.']);
    const nothing = await run(['connect', 'o/r'], undefined, { env: { PATH: dir } });
    expect(await nothing.done).toBe(1);
    expect(nothing.err).toEqual(['There is no GitHub token; set GH_TOKEN or GITHUB_TOKEN, or run gh auth login.']);
  });

  it('does not take the signals of the process when it is given an interrupt of its own, and does when it is not', async () => {
    const before = process.listenerCount('SIGINT');
    const result = await run(['connect', 'o/r', '--run', 'x']);
    await result.done;
    expect(process.listenerCount('SIGINT')).toBe(before);
    const github = await startFakeGithub();
    closers.push(() => github.close());
    const own = main(['connect', 'o/r', '--login', 'alice'], {
      env: { GH_TOKEN: 'secret-token', GITHUB_API_URL: github.url },
      out: () => undefined,
      err: () => undefined,
    });
    expect(process.listenerCount('SIGINT')).toBe(before + 1);
    expect(await own).toBe(1);
    expect(process.listenerCount('SIGINT')).toBe(before);
  });
});

describe.skipIf(!hasOpenSsh)(`the connect command (${SKIPPED})`, () => {
  let alice: TestKey;
  beforeAll(() => {
    alice = makeKey(dir, 'alice');
  });

  async function setup(expires?: string) {
    const github = await startFakeGithub();
    closers.push(() => github.close());
    github.addRun({ id: 42 });
    const host = await startFakeHost(
      { db: db.port },
      { allow: ['alice'], sshKeys: keysOf({ alice: [alice] }) },
      expires,
    );
    closers.push(() => host.channel.close());
    await host.publishTo(github, 42);
    return { github, host };
  }

  it('says which key signs without a comment when it has none, and never prints the path of the file', async () => {
    const { github } = await setup();
    const bare = join(dir, 'bare');
    copyFileSync(alice.file, bare);
    chmodSync(bare, 0o600);
    const result = await run(['connect', 'o/r', '--key', bare], github);
    await waitForOutput(() => result.out.includes('Press Ctrl-C to disconnect.'));
    result.interrupt();
    expect(await result.done).toBe(0);
    expect(result.err).toEqual([
      expect.stringMatching(/^Signing as alice with the ssh-ed25519 key SHA256:\S+ from the key file\.$/),
    ]);
    expect([...result.err, ...result.out].join('\n')).not.toContain(dir);
  });

  it('prints where each service is and how long the tunnel lasts, and runs until it is interrupted', async () => {
    const { github } = await setup(new Date(Date.now() + 54 * 60_000 + 20_000).toISOString());
    const result = await run(['connect', 'o/r', '--key', alice.file], github);
    await waitForOutput(() => result.out.includes('Press Ctrl-C to disconnect.'));
    expect(result.out[0]).toBe('Connected to run 42 of o/r as alice.');
    const line = result.out[1]!;
    expect(line).toMatch(/^db -> 127\.0\.0\.1:\d+$/);
    expect(result.out[2]).toMatch(/^The tunnel closes in about 5[34] minute\(s\), at \d{4}-\d\d-\d\dT[\d:.]+Z\.$/);
    const port = Number(line.split(':')[1]);
    const client = await ServiceClient.open({ host: '127.0.0.1', port }, 5_000, BANNER);
    try {
      expect(await client.ask('hello')).toBe('echo: hello');
    } finally {
      client.close();
    }
    result.interrupt();
    expect(await result.done).toBe(0);
    expect(result.out.at(-1)).toBe('Disconnected.');
    expect(result.err).toEqual([
      expect.stringMatching(
        /^Signing as alice with the ssh-ed25519 key SHA256:\S+ \(alice@example\.com\) from the key file\.$/,
      ),
    ]);
  });

  it('picks the key of ssh-agent that --key names, such as an RSA key by its comment', async () => {
    const rsa = makeKey(dir, 'rsa', 'rsa', 'laptop-rsa');
    const github = await startFakeGithub();
    closers.push(() => github.close());
    github.addRun({ id: 42 });
    const host = await startFakeHost({ db: db.port }, { allow: ['alice'], sshKeys: keysOf({ alice: [rsa] }) });
    closers.push(() => host.channel.close());
    await host.publishTo(github, 42);
    const agent = await startAgent(temporaryDirectory(), [alice, rsa]);
    closers.push(() => agent.stop());
    const env = { GH_TOKEN: 'secret-token', GITHUB_API_URL: github.url, SSH_AUTH_SOCK: agent.env.SSH_AUTH_SOCK };
    const result = await run(['connect', 'o/r', '--key', 'laptop-rsa'], github, { env });
    await waitForOutput(() => result.out.includes('Press Ctrl-C to disconnect.'));
    expect(result.out[0]).toBe('Connected to run 42 of o/r as alice.');
    result.interrupt();
    expect(await result.done).toBe(0);
  });

  it('stops with an error when the tunnel closes', async () => {
    const { github, host } = await setup();
    const result = await run(['connect', 'o/r', '--key', alice.file], github);
    await waitForOutput(() => result.out.includes('Press Ctrl-C to disconnect.'));
    await host.channel.close();
    expect(await result.done).toBe(1);
    expect(result.out.at(-1)).toBe('The tunnel closed, so the connection ended.');
  });

  it('ends at once when it was interrupted before it connected', async () => {
    const { github } = await setup();
    const controller = new AbortController();
    controller.abort();
    const out: string[] = [];
    const code = await main(['connect', 'o/r', '--key', alice.file], {
      env: { GH_TOKEN: 'secret-token', GITHUB_API_URL: github.url },
      out: (line) => out.push(line),
      err: () => undefined,
      interrupt: controller.signal,
    });
    expect(code).toBe(0);
    expect(out.at(-1)).toBe('Disconnected.');
  });
});

async function waitForOutput(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the output.');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
