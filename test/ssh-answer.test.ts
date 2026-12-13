import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { certificateFingerprint, makeCertificate } from '../src/certificate.js';
import type { KeyEvent, TunnelEvent } from '../src/events.js';
import { sshAnswer } from '../src/ssh-answer.js';
import { keyFingerprint, signedMessage, verifySignature } from '../src/ssh.js';
import { hasOpenSsh, makeKey, SKIPPED, startAgent, temporaryDirectory, type TestKey } from './helpers/ssh.js';

const dir = temporaryDirectory();
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// A stand-in for ssh whose configuration names the given line, so that the tests never read the real configuration.
function fakeSsh(name: string, output: string): string {
  const program = join(dir, name);
  writeFileSync(program, `#!/bin/sh\nprintf '%s\\n' '${output}'\n`);
  chmodSync(program, 0o755);
  return program;
}

describe.skipIf(!hasOpenSsh)(`sshAnswer with ssh-keygen (${SKIPPED})`, () => {
  let unconfigured: string;
  let alice: TestKey;
  let bob: TestKey;
  let cert: string;
  beforeAll(async () => {
    alice = makeKey(dir, 'alice', 'ed25519', 'alice@laptop');
    bob = makeKey(dir, 'bob', 'ed25519', 'bob@desktop');
    cert = (await makeCertificate()).cert;
    unconfigured = fakeSsh('ssh-none', 'identityagent none');
  });

  // Checks an answer as the gate does: its signature is of the message of this challenge, service and certificate.
  const check = (answer: string, challenge: string, service = 'db') => {
    const [prefix, login, blob] = answer.split(':');
    expect(prefix).toBe('ssh');
    expect(answer).not.toContain(' ');
    return {
      login,
      key: verifySignature(
        Buffer.from(blob!, 'base64'),
        signedMessage(challenge, service, certificateFingerprint(cert)),
      ),
    };
  };

  it('signs a challenge with the private key file that it is given', async () => {
    const answer = await sshAnswer({ login: 'Alice', service: 'db', cert, key: alice.file })('abc');
    const { login, key } = check(answer, 'abc');
    expect(login).toBe('alice');
    expect(key.toString('base64')).toContain(alice.line.split(' ')[1]!);
  });

  it('signs for one challenge, one service and one certificate', async () => {
    const answer = sshAnswer({ login: 'alice', service: 'db', cert, key: alice.file });
    const first = await answer('abc');
    expect(await answer('abc')).not.toBe('');
    expect(() => check(first, 'def')).toThrow('The signature does not match the message.');
    expect(() => check(first, 'abc', 'cache')).toThrow('The signature does not match the message.');
    const other = await makeCertificate();
    expect(() =>
      verifySignature(
        Buffer.from(first.split(':')[2]!, 'base64'),
        signedMessage('abc', 'db', certificateFingerprint(other.cert)),
      ),
    ).toThrow('The signature does not match the message.');
  });

  it('reports the key file that signs: a private file with a .pub next to it, a public file, and a private file alone', async () => {
    const seen: TunnelEvent[] = [];
    const onEvent = (event: TunnelEvent) => void seen.push(event);
    const rsa = makeKey(dir, 'file-report-rsa', 'rsa', 'rsa@file');
    const lone = makeKey(dir, 'file-report-lone', 'ed25519');
    rmSync(lone.publicFile);
    for (const key of [alice.file, bob.publicFile, rsa.file, lone.file]) {
      await sshAnswer({ login: 'alice', service: 'db', cert, key, onEvent })('abc');
    }
    const base = { type: 'key', login: 'alice', source: 'key-file' } satisfies Partial<KeyEvent>;
    const fingerprint = (key: TestKey) => keyFingerprint(Buffer.from(key.line.split(' ')[1]!, 'base64'));
    expect(seen).toEqual([
      { ...base, keyType: 'ssh-ed25519', fingerprint: fingerprint(alice), comment: 'alice@laptop' },
      { ...base, keyType: 'ssh-ed25519', fingerprint: fingerprint(bob), comment: 'bob@desktop' },
      { ...base, keyType: 'ssh-rsa', fingerprint: fingerprint(rsa), comment: 'rsa@file' },
      { ...base, keyType: 'ssh-ed25519', fingerprint: fingerprint(lone) },
    ]);
    expect(JSON.stringify(seen)).not.toContain(dir);
  });

  it('does not report a key that fails to sign', async () => {
    const seen: TunnelEvent[] = [];
    await expect(
      sshAnswer({
        login: 'alice',
        service: 'db',
        cert,
        key: join(dir, 'missing'),
        env: { PATH: '' },
        onEvent: (event) => void seen.push(event),
      })('abc'),
    ).rejects.toThrow();
    expect(seen).toEqual([]);
  });

  it('leaves nothing of the message in the temporary directory', async () => {
    // The directory that it makes comes from the environment, which here is an empty one that nothing else uses.
    const own = temporaryDirectory();
    const earlier = process.env.TMPDIR;
    process.env.TMPDIR = own;
    try {
      expect(tmpdir()).toBe(own);
      await sshAnswer({ login: 'alice', service: 'db', cert, key: alice.file })('abc');
      await expect(
        sshAnswer({ login: 'alice', service: 'db', cert, key: join(dir, 'missing') })('abc'),
      ).rejects.toThrow();
      expect(readdirSync(own)).toEqual([]);
    } finally {
      if (earlier === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = earlier;
    }
  });

  it('says why when the key file is missing, or ssh-keygen is not there', async () => {
    // A name that is no file is looked up in the agent, which here is not there.
    const env = { ...process.env, SSH_AUTH_SOCK: join(dir, 'nothing.sock') };
    await expect(
      sshAnswer({ login: 'alice', service: 'db', cert, key: join(dir, 'missing'), env, ssh: unconfigured })('abc'),
    ).rejects.toThrow(/^ssh-add failed: .+\.$/);
    await expect(
      sshAnswer({ login: 'alice', service: 'db', cert, key: alice.file, keygen: join(dir, 'none') })('abc'),
    ).rejects.toThrow(`Could not run ${join(dir, 'none')}, which is part of OpenSSH; install it.`);
  });

  it('says why when ssh-keygen fails without a message', async () => {
    const program = join(dir, 'silent');
    writeFileSync(program, '#!/bin/sh\nexit 3\n');
    chmodSync(program, 0o755);
    await expect(
      sshAnswer({ login: 'alice', service: 'db', cert, key: alice.file, keygen: program })('abc'),
    ).rejects.toThrow(/^.*silent failed: Command failed.*\.$/);
  });

  it('refuses a key that this version cannot sign for, before it runs anything', async () => {
    const rsa = makeKey(dir, 'rsa1024', 'rsa', undefined, 1024);
    await expect(sshAnswer({ login: 'alice', service: 'db', cert, key: rsa.publicFile })('abc')).rejects.toThrow(
      'The ssh-rsa key has 1024 bits, and at least 2048 are needed.',
    );
    const token = join(dir, 'token.pub');
    const name = Buffer.from('sk-ssh-ed25519@openssh.com');
    const blob = Buffer.concat([Buffer.from([0, 0, 0, name.length]), name, Buffer.alloc(8)]);
    writeFileSync(token, `sk-ssh-ed25519@openssh.com ${blob.toString('base64')} token\n`);
    await expect(sshAnswer({ login: 'alice', service: 'db', cert, key: token })('abc')).rejects.toThrow(
      'The key type sk-ssh-ed25519@openssh.com is not supported, since its signatures cannot be checked here; use an ssh-ed25519 or ssh-rsa key.',
    );
  });

  it('rejects a login that is not one, when it is made', () => {
    expect(() => sshAnswer({ login: 'a b', service: 'db', cert, key: alice.file })).toThrow(
      '"a b" is not a GitHub login',
    );
  });

  describe('with an agent', () => {
    let agent: Awaited<ReturnType<typeof startAgent>>;
    beforeAll(async () => {
      agent = await startAgent(dir, [alice, bob]);
    });
    afterAll(() => agent.stop());

    it('signs with the first ssh-ed25519 key that the agent holds, or the first that matches the choice', async () => {
      const first = check(await sshAnswer({ login: 'alice', service: 'db', cert, env: agent.env })('abc'), 'abc');
      expect(first.key.toString('base64')).toContain(alice.line.split(' ')[1]!);
      const chosen = check(
        await sshAnswer({ login: 'bob', service: 'db', cert, env: agent.env, key: 'bob@desktop' })('abc'),
        'abc',
      );
      expect(chosen.key.toString('base64')).toContain(bob.line.split(' ')[1]!);
    });

    it('picks a key by name, by fingerprint with or without SHA256:, and takes the first that matches', async () => {
      const fingerprint = keyFingerprint(Buffer.from(bob.line.split(' ')[1]!, 'base64'));
      const signer = async (key: string, env = agent.env) =>
        check(await sshAnswer({ login: 'bob', service: 'db', cert, env, key })('abc'), 'abc').key.toString('base64');
      for (const key of ['desktop', fingerprint, fingerprint.replace('SHA256:', ''), bob.line.split(' ')[1]!]) {
        expect(await signer(key)).toContain(bob.line.split(' ')[1]!);
      }
      // Both keys have an example name in their line, so the first of the agent wins.
      expect(await signer('@')).toContain(alice.line.split(' ')[1]!);
    });

    it('signs with an RSA key that the agent holds, found by its fingerprint', async () => {
      const rsa = makeKey(dir, 'agent-rsa2048', 'rsa', 'rsa@desktop');
      const holder = await startAgent(temporaryDirectory(), [alice, rsa]);
      try {
        const fingerprint = keyFingerprint(Buffer.from(rsa.line.split(' ')[1]!, 'base64'));
        const answer = await sshAnswer({ login: 'alice', service: 'db', cert, env: holder.env, key: fingerprint })(
          'abc',
        );
        expect(check(answer, 'abc').key.toString('base64')).toContain(rsa.line.split(' ')[1]!);
      } finally {
        holder.stop();
      }
    });

    it('never reads a fingerprint as a file, and prefers a file to a key of the agent with that name', async () => {
      const fingerprint = keyFingerprint(Buffer.from(bob.line.split(' ')[1]!, 'base64'));
      const folder = temporaryDirectory();
      // A file that is named like the fingerprint is not used.
      const named = join(folder, fingerprint);
      mkdirSync(dirname(named), { recursive: true });
      writeFileSync(named, 'not a key');
      const earlier = process.cwd();
      process.chdir(folder);
      try {
        const answer = await sshAnswer({ login: 'bob', service: 'db', cert, env: agent.env, key: fingerprint })('abc');
        expect(check(answer, 'abc').key.toString('base64')).toContain(bob.line.split(' ')[1]!);
      } finally {
        process.chdir(earlier);
        rmSync(folder, { recursive: true, force: true });
      }
      // A file whose name also matches a key of the agent is the key.
      const answer = await sshAnswer({ login: 'alice', service: 'db', cert, env: agent.env, key: alice.file })('abc');
      expect(check(answer, 'abc').key.toString('base64')).toContain(alice.line.split(' ')[1]!);
      const decoy = join(dir, 'bob@desktop');
      writeFileSync(decoy, readFileSync(alice.file));
      chmodSync(decoy, 0o600);
      const wins = await sshAnswer({ login: 'alice', service: 'db', cert, env: agent.env, key: decoy })('abc');
      expect(check(wins, 'abc').key.toString('base64')).toContain(alice.line.split(' ')[1]!);
    });

    it('reports the key of the agent that signs, with its comment and no key material', async () => {
      const rsa = makeKey(dir, 'agent-report-rsa', 'rsa', 'rsa@report');
      const held = await startAgent(temporaryDirectory(), [rsa, alice]);
      try {
        const seen: TunnelEvent[] = [];
        const onEvent = (event: TunnelEvent) => void seen.push(event);
        const make = (key?: string) =>
          sshAnswer({
            login: 'alice',
            service: 'db',
            cert,
            env: held.env,
            ssh: unconfigured,
            onEvent,
            ...(key ? { key } : {}),
          });
        await make()('abc');
        await make('alice@laptop')('abc');
        expect(seen).toEqual([
          {
            type: 'key',
            login: 'alice',
            keyType: 'ssh-rsa',
            fingerprint: expect.stringMatching(/^SHA256:\S+$/),
            comment: 'rsa@report',
            source: 'agent',
          },
          {
            type: 'key',
            login: 'alice',
            keyType: 'ssh-ed25519',
            fingerprint: keyFingerprint(Buffer.from(alice.line.split(' ')[1]!, 'base64')),
            comment: 'alice@laptop',
            source: 'agent',
          },
        ]);
        expect(JSON.stringify(seen)).not.toContain('PRIVATE');
      } finally {
        held.stop();
      }
    });

    it('signs with a public key file, since the agent holds the private key', async () => {
      const answer = await sshAnswer({ login: 'bob', service: 'db', cert, env: agent.env, key: bob.publicFile })('abc');
      expect(check(answer, 'abc').key.toString('base64')).toContain(bob.line.split(' ')[1]!);
    });

    it('says so when the agent holds no key, or none that matches', async () => {
      await expect(
        sshAnswer({ login: 'alice', service: 'db', cert, env: agent.env, ssh: unconfigured, key: 'carol' })('abc'),
      ).rejects.toThrow(
        /^"carol" is not a key file, and no key of ssh-agent matches it; ssh-agent holds these supported keys: SHA256:\S+ \(alice@laptop\), SHA256:\S+ \(bob@desktop\)\.$/,
      );
    });

    it('says so when the agent has no keys, or none of the type that the gate checks', async () => {
      const small = makeKey(dir, 'agent-rsa1024', 'rsa', undefined, 1024);
      const ecdsa = makeKey(dir, 'agent-ecdsa', 'ecdsa');
      const empty = await startAgent(temporaryDirectory(), []);
      try {
        await expect(
          sshAnswer({ login: 'alice', service: 'db', cert, env: empty.env, ssh: unconfigured })('abc'),
        ).rejects.toThrow('ssh-add failed: The agent has no identities.');
        for (const key of [small, ecdsa]) execFileSync('ssh-add', ['-q', key.file], { env: empty.env });
        await expect(
          sshAnswer({ login: 'alice', service: 'db', cert, env: empty.env, ssh: unconfigured })('abc'),
        ).rejects.toThrow(
          'ssh-agent holds no ssh-ed25519 key or ssh-rsa key of 2048 bits or more; add one with ssh-add, or name a key file.',
        );
      } finally {
        empty.stop();
      }
    });
  });

  it('says so when there is no agent, or no key in it', async () => {
    const env = { ...process.env, SSH_AUTH_SOCK: join(dir, 'nothing.sock') };
    await expect(sshAnswer({ login: 'alice', service: 'db', cert, env, ssh: unconfigured })('abc')).rejects.toThrow(
      /^ssh-add failed: .+\.$/,
    );
    await expect(
      sshAnswer({ login: 'alice', service: 'db', cert, env, ssh: unconfigured, add: join(dir, 'none') })('abc'),
    ).rejects.toThrow('which is part of OpenSSH; install it.');
  });

  describe('with the agent that the ssh configuration names', () => {
    let configured: Awaited<ReturnType<typeof startAgent>>;
    let other: Awaited<ReturnType<typeof startAgent>>;
    let empty: Awaited<ReturnType<typeof startAgent>>;
    let ssh: string;
    const socketOf = (agent: { env: NodeJS.ProcessEnv }) => agent.env.SSH_AUTH_SOCK!;
    beforeAll(async () => {
      // The configured agent holds bob's key, and the other one alice's.
      configured = await startAgent(temporaryDirectory(), [bob]);
      other = await startAgent(temporaryDirectory(), [alice]);
      empty = await startAgent(temporaryDirectory(), []);
      ssh = fakeSsh('ssh-configured', `identityagent ${socketOf(configured)}`);
    });
    afterAll(() => {
      configured.stop();
      other.stop();
      empty.stop();
    });

    const answer = (options: Partial<Parameters<typeof sshAnswer>[0]>) =>
      sshAnswer({ login: 'alice', service: 'db', cert, ssh, ...options })('abc');
    const without = (...names: string[]) => {
      const env = { ...process.env };
      for (const name of names) delete env[name];
      return env;
    };

    it('prefers the key in SSH_AUTH_SOCK to the configured agent', async () => {
      const { key } = check(await answer({ env: other.env }), 'abc');
      expect(key.toString('base64')).toContain(alice.line.split(' ')[1]!);
    });

    it('uses the configured agent when SSH_AUTH_SOCK has no key, no agent, or is unset', async () => {
      for (const env of [
        empty.env,
        { ...process.env, SSH_AUTH_SOCK: join(dir, 'nothing.sock') },
        without('SSH_AUTH_SOCK'),
      ]) {
        const { key } = check(await answer({ env }), 'abc');
        expect(key.toString('base64')).toContain(bob.line.split(' ')[1]!);
      }
    });

    it('uses the configured agent when SSH_AUTH_SOCK has no key that matches', async () => {
      const { key } = check(await answer({ env: other.env, key: 'bob@desktop' }), 'abc');
      expect(key.toString('base64')).toContain(bob.line.split(' ')[1]!);
    });

    it('applies the match in the configured agent too, and keeps the first error', async () => {
      await expect(answer({ env: empty.env, key: 'carol' })).rejects.toThrow(
        'ssh-add failed: The agent has no identities.',
      );
      await expect(answer({ env: other.env, key: 'carol' })).rejects.toThrow(
        /^"carol" is not a key file, and no key of ssh-agent matches it; ssh-agent holds these supported keys: SHA256:\S+ \(alice@laptop\)\.$/,
      );
    });

    it('signs with the socket of the configured agent, which alone holds the key', async () => {
      // The agent of SSH_AUTH_SOCK would not sign for bob's key, so a good signature came from the configured one.
      const env = { ...empty.env };
      const { key } = check(await answer({ env, keygen: 'ssh-keygen' }), 'abc');
      expect(key.toString('base64')).toContain(bob.line.split(' ')[1]!);
      expect(env.SSH_AUTH_SOCK).toBe(socketOf(empty));
    });

    it('keeps the first error when the configuration names no usable agent', async () => {
      const first = await answer({ env: empty.env, ssh: unconfigured }).catch((error: Error) => error.message);
      expect(first).toBe('ssh-add failed: The agent has no identities.');
      const lines = [
        'identityagent none',
        'identityagent SSH_AUTH_SOCK',
        'identityagent ',
        'identityagent relative.sock',
        `identityagent ${join(dir, 'missing.sock')}`,
        `identityagent ${dir}`,
        'user alice',
      ];
      for (const [index, line] of lines.entries()) {
        await expect(answer({ env: empty.env, ssh: fakeSsh(`ssh-line-${index}`, line) })).rejects.toThrow(first);
      }
    });

    it('keeps the first error when ssh fails, hangs or is missing', async () => {
      const failing = join(dir, 'ssh-fails');
      writeFileSync(failing, '#!/bin/sh\nexit 255\n');
      chmodSync(failing, 0o755);
      const hanging = join(dir, 'ssh-hangs');
      writeFileSync(hanging, '#!/bin/sh\nsleep 30\n');
      chmodSync(hanging, 0o755);
      for (const program of [failing, hanging, join(dir, 'no-ssh')]) {
        await expect(answer({ env: empty.env, ssh: program })).rejects.toThrow(
          'ssh-add failed: The agent has no identities.',
        );
      }
    }, 20_000);

    it('reads the agent from the real ssh -G, with a path that has a space', async () => {
      const folder = join(temporaryDirectory(), 'a b');
      mkdirSync(folder);
      const spaced = await startAgent(folder, [bob]);
      try {
        const config = join(dir, 'ssh-config');
        writeFileSync(config, `Host *\n  IdentityAgent "${socketOf(spaced)}"\n`);
        const wrapper = join(dir, 'ssh-real');
        writeFileSync(wrapper, `#!/bin/sh\nexec ssh -F '${config}' "$@"\n`);
        chmodSync(wrapper, 0o755);
        const { key } = check(await answer({ env: empty.env, ssh: wrapper }), 'abc');
        expect(key.toString('base64')).toContain(bob.line.split(' ')[1]!);
      } finally {
        spaced.stop();
      }
    });
  });
});
