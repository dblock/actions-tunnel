import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { connect, findToken, type Connection, type ConnectOptions } from '../src/connect.js';
import { startFakeGithub, type FakeGithub } from './helpers/fake-github.js';
import { startFakeHost, type FakeHost } from './helpers/outside.js';
import { BANNER, ServiceClient, startService } from './helpers/service.js';
import { hasOpenSsh, keysOf, makeKey, SKIPPED, startAgent, temporaryDirectory, type TestKey } from './helpers/ssh.js';

const TOKEN = 'secret-token';
const dir = temporaryDirectory();
const db = await startService();
const cache = await startService('cache ready');
afterAll(async () => {
  await Promise.all([db.close(), cache.close()]);
  rmSync(dir, { recursive: true, force: true });
});

let github: FakeGithub;
const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function fakeGithub(): Promise<FakeGithub> {
  github = await startFakeGithub(TOKEN);
  closers.push(() => github.close());
  return github;
}

async function host(allow: string[], keys: TestKey[], expires?: string): Promise<FakeHost> {
  const started = await startFakeHost(
    { db: db.port, cache: cache.port },
    { allow, sshKeys: keysOf({ alice: keys }) },
    expires,
  );
  closers.push(() => started.channel.close());
  return started;
}

const environment = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  GITHUB_API_URL: github.url,
  GH_TOKEN: TOKEN,
  PATH: process.env.PATH,
  ...extra,
});

async function connected(options: Partial<ConnectOptions> & { key?: string }): Promise<Connection> {
  const connection = await connect({ repo: 'o/r', env: environment(), keepaliveMs: 20, ...options });
  closers.push(() => connection.close());
  return connection;
}

describe.skipIf(!hasOpenSsh)(`connect (${SKIPPED})`, () => {
  let alice: TestKey;
  let mallory: TestKey;
  beforeAll(() => {
    alice = makeKey(dir, 'alice');
    mallory = makeKey(dir, 'mallory');
  });

  it('finds the latest run in progress that has an endpoint, and reaches every service through the real gate', async () => {
    await fakeGithub();
    github.addRun({ id: 5 });
    github.addRun({ id: 7 });
    // Run 9 is the newest and has no endpoint, so run 7 is the latest that has one, and run 5 has one too.
    github.addRun({ id: 9 });
    await (await host(['alice'], [alice])).publishTo(github, 7);
    await (await host(['alice'], [alice])).publishTo(github, 5);
    const lines: string[] = [];
    const connection = await connected({ key: alice.file, log: (line) => lines.push(line) });
    expect(connection.run.id).toBe(7);
    expect(connection.login).toBe('alice');
    expect(connection.expires).toBeUndefined();
    expect(lines).toEqual(['Found the endpoint of run 7 of o/r.']);
    expect(Object.keys(connection.services)).toEqual(['db', 'cache']);
    for (const [service, banner] of [
      ['db', BANNER],
      ['cache', 'cache ready'],
    ] as const) {
      const client = await ServiceClient.open(connection.services[service]!, 5_000, banner);
      try {
        expect(await client.ask('from-laptop')).toBe('echo: from-laptop');
      } finally {
        client.close();
      }
    }
    // The token went to the API alone, which redirects the download to a server that never saw it.
    const authorized = github.requests.filter((request) => request.authorization !== undefined);
    expect(authorized.length).toBeGreaterThan(0);
    expect(authorized.every((request) => request.server === 'api' && request.authorization === `Bearer ${TOKEN}`)).toBe(
      true,
    );
    expect(github.requests.some((request) => request.server === 'blob')).toBe(true);
    expect(
      github.requests
        .filter((request) => request.server === 'blob')
        .every((request) => request.authorization === undefined),
    ).toBe(true);
  });

  it('takes the time that the tunnel closes from the endpoint, and the login from the token', async () => {
    await fakeGithub();
    github.addRun({ id: 7 });
    const expires = new Date(Date.now() + 3_600_000).toISOString();
    await (await host(['alice'], [alice], expires)).publishTo(github, 7);
    const connection = await connected({ key: alice.file });
    expect(connection.expires?.toISOString()).toBe(expires);
    expect(github.requests.map((request) => request.path)).toContain('/user');
  });

  it('ignores an expiry that is not a date', async () => {
    await fakeGithub();
    github.addRun({ id: 7 });
    await (await host(['alice'], [alice], 'soon')).publishTo(github, 7);
    expect((await connected({ key: alice.file })).expires).toBeUndefined();
  });

  it('connects to the run that it is told to, of the attempt that it is in, on the ports that it is told to', async () => {
    await fakeGithub();
    github.addRun({ id: 7, attempt: 2, status: 'completed' });
    const started = await host(['alice'], [alice]);
    github.addArtifact(
      7,
      'tunnel-endpoint-2',
      [...started.artifacts.artifacts.get('tunnel-endpoint-1')!.files.values()][0]!,
    );
    const probe = await startService();
    const { port } = probe;
    await probe.close();
    const connection = await connected({ key: alice.file, run: 7, login: 'Alice', ports: { db: port } });
    expect(connection.services.db).toEqual({ host: '127.0.0.1', port });
    expect(connection.services.cache!.port).not.toBe(port);
    const client = await ServiceClient.open(connection.services.db!, 5_000, BANNER);
    client.close();
    // The login came from the option, so the API was not asked who the token belongs to.
    expect(github.requests.map((request) => request.path)).not.toContain('/user');
  });

  it('says that a local port is in use, and which', async () => {
    await fakeGithub();
    github.addRun({ id: 7 });
    await (await host(['alice'], [alice])).publishTo(github, 7);
    await expect(connected({ key: alice.file, login: 'alice', ports: { db: db.port } })).rejects.toThrow(
      `The local port ${db.port} is in use; choose another with --service name=port.`,
    );
  });

  it('only looks at the runs of a branch when asked to', async () => {
    await fakeGithub();
    github.addRun({ id: 7, branch: 'main' });
    github.addRun({ id: 8, branch: 'feature' });
    await (await host(['alice'], [alice])).publishTo(github, 7);
    await (await host(['alice'], [alice])).publishTo(github, 8);
    expect((await connected({ key: alice.file, branch: 'main' })).run.id).toBe(7);
    expect((await connected({ key: alice.file, branch: 'feature' })).run.id).toBe(8);
    await expect(connected({ key: alice.file, branch: 'none' })).rejects.toThrow(
      'No run of o/r on the branch none is in progress.',
    );
  });

  it('finds a host by its name', async () => {
    await fakeGithub();
    github.addRun({ id: 7 });
    const started = await host(['alice'], [alice]);
    github.addArtifact(
      7,
      'cache-endpoint-1',
      [...started.artifacts.artifacts.get('tunnel-endpoint-1')!.files.values()][0]!,
    );
    expect((await connected({ key: alice.file, name: 'cache' })).run.id).toBe(7);
    await expect(connected({ key: alice.file, name: 'other' })).rejects.toThrow(
      'No endpoint was published by a host named other in run 7 of o/r; check that its host action runs, and its name input.',
    );
  });

  it('signs with a key that ssh-agent holds, the first one or the one that matches', async () => {
    await fakeGithub();
    github.addRun({ id: 7 });
    await (await host(['alice'], [alice])).publishTo(github, 7);
    const agent = await startAgent(temporaryDirectory(), [mallory, alice]);
    closers.push(() => agent.stop());
    const env = environment({ SSH_AUTH_SOCK: agent.env.SSH_AUTH_SOCK });
    // The first key of the agent is not alice's, which the host refuses, and the match finds hers.
    await expect(connect({ repo: 'o/r', env, login: 'alice' })).rejects.toThrow(
      'The host did not accept the ssh key of alice',
    );
    const connection = await connect({ repo: 'o/r', env, login: 'alice', key: 'alice@example.com' });
    closers.push(() => connection.close());
    expect(Object.keys(connection.services)).toEqual(['db', 'cache']);
  });

  it('reports a key once, with the login, however many services it signs for', async () => {
    await fakeGithub();
    github.addRun({ id: 7 });
    await (await host(['alice'], [alice])).publishTo(github, 7);
    const seen: [string, string | undefined][] = [];
    const connection = await connected({
      key: alice.file,
      onEvent: (event) => {
        if (event.type === 'key') seen.push([event.fingerprint, event.login]);
      },
    });
    // Both services answered, and a second connection to one signs again, with the same key.
    const { port } = connection.services.db!;
    (await ServiceClient.open({ host: '127.0.0.1', port }, 5_000, BANNER)).close();
    expect(Object.keys(connection.services)).toEqual(['db', 'cache']);
    expect(seen).toEqual([[expect.stringMatching(/^SHA256:/), 'alice']]);
  });

  it('says why when the host does not let this login in, in sentences', async () => {
    await fakeGithub();
    github.addRun({ id: 7 });
    const none = await host([], []);
    await none.publishTo(github, 7);
    await expect(connected({ key: alice.file })).rejects.toThrow(
      'The host of run 7 allows no logins; set the allow input of its host action.',
    );
    github.addRun({ id: 8 });
    await (await host(['bob', 'carol'], [alice])).publishTo(github, 8);
    await expect(connected({ key: alice.file })).rejects.toThrow(
      'The host of run 8 does not allow alice; it allows bob, carol.',
    );
  });

  it('says why when it cannot sign, as it is, without hiding it behind what it knows about refusals', async () => {
    await fakeGithub();
    github.addRun({ id: 7 });
    await (await host(['alice'], [alice])).publishTo(github, 7);
    await expect(connected({ key: alice.file, keygen: join(dir, 'none') })).rejects.toThrow(
      `Could not run ${join(dir, 'none')}, which is part of OpenSSH; install it.`,
    );
  });

  it('says so when the host refuses the key, which is not one that GitHub lists for the login', async () => {
    await fakeGithub();
    github.addRun({ id: 7 });
    const started = await host(['alice'], [alice]);
    await started.publishTo(github, 7);
    await expect(connected({ key: mallory.file })).rejects.toThrow(
      'The host did not accept the ssh key of alice; the keys that GitHub lists for alice must include an ssh-ed25519 key, or an ssh-rsa key of 2048 bits or more, that signs.',
    );
    expect(started.logs.some((line) => line.includes('Refused an ssh answer'))).toBe(true);
  });

  it('knows when the tunnel is gone', async () => {
    await fakeGithub();
    github.addRun({ id: 7 });
    const started = await host(['alice'], [alice]);
    await started.publishTo(github, 7);
    const connection = await connected({ key: alice.file });
    // The tunnel passes a few checks first, which a tunnel that is still there does.
    await new Promise((resolve) => setTimeout(resolve, 150));
    await started.channel.close();
    await expect(connection.closed).resolves.toBe('The tunnel closed, so the connection ended.');
  });

  it('settles as disconnected when it is closed on purpose', async () => {
    await fakeGithub();
    github.addRun({ id: 7 });
    await (await host(['alice'], [alice])).publishTo(github, 7);
    const connection = await connected({ key: alice.file });
    connection.close();
    await expect(connection.closed).resolves.toBe('Disconnected.');
  });
});

describe('connect without a run to reach', () => {
  it('says that no run is in progress, and that none has an endpoint', async () => {
    await fakeGithub();
    await expect(connected({ login: 'alice' })).rejects.toThrow('No run of o/r is in progress.');
    github.addRun({ id: 7 });
    github.addRun({ id: 8 });
    await expect(connected({ login: 'alice' })).rejects.toThrow(
      'No endpoint was published by a host named tunnel in the runs 8, 7 of o/r; check that its host action runs, and its name input.',
    );
  });

  it('says why when the host failed, and when the endpoint holds nothing', async () => {
    await fakeGithub();
    github.addRun({ id: 7 });
    github.addArtifact(7, 'tunnel-endpoint-1', JSON.stringify({ error: 'Nothing listens on port 5432.' }));
    await expect(connected({ login: 'alice' })).rejects.toThrow('The host failed: Nothing listens on port 5432.');
    github.addRun({ id: 8 });
    github.addArtifact(8, 'tunnel-endpoint-1', '{}');
    await expect(connected({ login: 'alice', run: 8 })).rejects.toThrow('The endpoint artifact holds no endpoint: {}');
  });

  it('skips an artifact that has expired', async () => {
    await fakeGithub();
    github.addRun({ id: 7 });
    github.addArtifact(7, 'tunnel-endpoint-1', '{}', { expired: true });
    await expect(connected({ login: 'alice' })).rejects.toThrow('No endpoint was published');
  });

  it('says what GitHub said, for a token that it does not accept, a run that it does not have, and a failure', async () => {
    await fakeGithub();
    await expect(connect({ repo: 'o/r', login: 'alice', env: environment({ GH_TOKEN: 'wrong' }) })).rejects.toThrow(
      'GitHub did not accept the token; check GH_TOKEN or GITHUB_TOKEN, or run gh auth login.',
    );
    await expect(connected({ login: 'alice', run: 99 })).rejects.toThrow(
      'GitHub has no run 99 of o/r, or the token cannot see it.',
    );
    github.fail('/repos/o/r/actions/runs', 403);
    await expect(connected({ login: 'alice' })).rejects.toThrow(
      "GitHub refused the token for runs of o/r; it needs read access to the repository's Actions.",
    );
    github.fail('/repos/o/r/actions/runs', 500);
    await expect(connected({ login: 'alice' })).rejects.toThrow('GitHub answered 500 for runs of o/r.');
    github.fail('/repos/o/r/actions/runs', 410);
    await expect(connected({ login: 'alice' })).rejects.toThrow('GitHub no longer has runs of o/r, since it expired.');
  });

  it('says that GitHub cannot be reached', async () => {
    const closed = await startFakeGithub();
    const { url } = closed;
    await closed.close();
    await expect(
      connect({ repo: 'o/r', login: 'alice', env: { GITHUB_API_URL: url, GH_TOKEN: TOKEN } }),
    ).rejects.toThrow(/^Could not reach GitHub at http:\/\/127\.0\.0\.1:\d+: .+\.$/);
  });

  it('asks the API for the login of the token, and says when it cannot', async () => {
    await fakeGithub();
    github.fail('/user', 404);
    await expect(connected({})).rejects.toThrow('GitHub has no user for the token, or the token cannot see it.');
  });

  it('checks the repository and the name of the host before it asks anything', async () => {
    await fakeGithub();
    await expect(connected({ repo: 'o' })).rejects.toThrow('The repository must be owner/repo, not "o".');
    await expect(connected({ repo: 'a/b/c' })).rejects.toThrow('The repository must be owner/repo, not "a/b/c".');
    await expect(connected({ name: 'Tunnel' })).rejects.toThrow(
      'The name of the host must be lower case letters and digits joined by hyphens, not "Tunnel".',
    );
    await expect(connected({ login: 'a b' })).rejects.toThrow('"a b" is not a GitHub login');
    expect(github.requests).toEqual([]);
  });
});

describe('findToken', () => {
  it('takes GITHUB_TOKEN, then GH_TOKEN, then the token of gh, and fails with a sentence', async () => {
    const gh = async () => 'from-gh';
    expect(await findToken({ GITHUB_TOKEN: 'a', GH_TOKEN: 'b' }, gh)).toBe('a');
    expect(await findToken({ GH_TOKEN: 'b' }, gh)).toBe('b');
    expect(await findToken({}, gh)).toBe('from-gh');
    await expect(findToken({}, async () => '')).rejects.toThrow(
      'There is no GitHub token; set GH_TOKEN or GITHUB_TOKEN, or run gh auth login.',
    );
  });

  it.skipIf(process.platform === 'win32')(
    'asks gh itself when it is not given a way, and has no token when gh is not there',
    async () => {
      const program = join(dir, 'bin');
      mkdirSync(program);
      writeFileSync(join(program, 'gh'), '#!/bin/sh\n[ "$1 $2" = "auth token" ] && echo from-fake-gh\n');
      chmodSync(join(program, 'gh'), 0o755);
      expect(await findToken({ PATH: program })).toBe('from-fake-gh');
      await expect(findToken({ PATH: dir })).rejects.toThrow('There is no GitHub token');
    },
  );
});
