import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { certificateFingerprint, makeCertificate } from '../src/certificate.js';
import { sshAnswer } from '../src/ssh-answer.js';
import { signedMessage, verifySignature } from '../src/ssh.js';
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
    const answer = await sshAnswer({ login: 'Alice', service: 'db', cert, file: alice.file })('abc');
    const { login, key } = check(answer, 'abc');
    expect(login).toBe('alice');
    expect(key.toString('base64')).toContain(alice.line.split(' ')[1]!);
  });

  it('signs for one challenge, one service and one certificate', async () => {
    const answer = sshAnswer({ login: 'alice', service: 'db', cert, file: alice.file });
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

  it('leaves nothing of the message in the temporary directory', async () => {
    // The directory that it makes comes from the environment, which here is an empty one that nothing else uses.
    const own = temporaryDirectory();
    const earlier = process.env.TMPDIR;
    process.env.TMPDIR = own;
    try {
      expect(tmpdir()).toBe(own);
      await sshAnswer({ login: 'alice', service: 'db', cert, file: alice.file })('abc');
      await expect(
        sshAnswer({ login: 'alice', service: 'db', cert, file: join(dir, 'missing') })('abc'),
      ).rejects.toThrow();
      expect(readdirSync(own)).toEqual([]);
    } finally {
      if (earlier === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = earlier;
    }
  });

  it('says why when the key file is missing, or ssh-keygen is not there', async () => {
    await expect(sshAnswer({ login: 'alice', service: 'db', cert, file: join(dir, 'missing') })('abc')).rejects.toThrow(
      /^ssh-keygen failed: .+\.$/,
    );
    await expect(
      sshAnswer({ login: 'alice', service: 'db', cert, file: alice.file, keygen: join(dir, 'none') })('abc'),
    ).rejects.toThrow(`Could not run ${join(dir, 'none')}, which is part of OpenSSH; install it.`);
  });

  it('says why when ssh-keygen fails without a message', async () => {
    const program = join(dir, 'silent');
    writeFileSync(program, '#!/bin/sh\nexit 3\n');
    chmodSync(program, 0o755);
    await expect(
      sshAnswer({ login: 'alice', service: 'db', cert, file: alice.file, keygen: program })('abc'),
    ).rejects.toThrow(/^.*silent failed: Command failed.*\.$/);
  });

  it('refuses a key that this version cannot sign for, before it runs anything', async () => {
    const rsa = makeKey(dir, 'rsa', 'rsa');
    await expect(sshAnswer({ login: 'alice', service: 'db', cert, file: rsa.publicFile })('abc')).rejects.toThrow(
      'The key type ssh-rsa is not supported; use an ssh-ed25519 key.',
    );
    const token = join(dir, 'token.pub');
    writeFileSync(token, 'sk-ssh-ed25519@openssh.com AAAAGnNr token\n');
    await expect(sshAnswer({ login: 'alice', service: 'db', cert, file: token })('abc')).rejects.toThrow(
      'The key type sk-ssh-ed25519@openssh.com is not supported, since the gate cannot check its signatures; use an ssh-ed25519 key.',
    );
  });

  it('rejects a login that is not one, when it is made', () => {
    expect(() => sshAnswer({ login: 'a b', service: 'db', cert, file: alice.file })).toThrow(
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
        await sshAnswer({ login: 'bob', service: 'db', cert, env: agent.env, match: 'bob@desktop' })('abc'),
        'abc',
      );
      expect(chosen.key.toString('base64')).toContain(bob.line.split(' ')[1]!);
    });

    it('signs with a public key file, since the agent holds the private key', async () => {
      const answer = await sshAnswer({ login: 'bob', service: 'db', cert, env: agent.env, file: bob.publicFile })(
        'abc',
      );
      expect(check(answer, 'abc').key.toString('base64')).toContain(bob.line.split(' ')[1]!);
    });

    it('says so when the agent holds no key, or none that matches', async () => {
      await expect(
        sshAnswer({ login: 'alice', service: 'db', cert, env: agent.env, ssh: unconfigured, match: 'carol' })('abc'),
      ).rejects.toThrow(
        'ssh-agent holds no ssh-ed25519 key with "carol" in its line; check ssh-add -L, or name a key file.',
      );
    });

    it('says so when the agent has no keys, or none of the type that the gate checks', async () => {
      const rsa = makeKey(dir, 'agent-rsa', 'rsa');
      const empty = await startAgent(temporaryDirectory(), []);
      try {
        await expect(
          sshAnswer({ login: 'alice', service: 'db', cert, env: empty.env, ssh: unconfigured })('abc'),
        ).rejects.toThrow('ssh-add failed: The agent has no identities.');
        execFileSync('ssh-add', ['-q', rsa.file], { env: empty.env });
        await expect(
          sshAnswer({ login: 'alice', service: 'db', cert, env: empty.env, ssh: unconfigured })('abc'),
        ).rejects.toThrow('ssh-agent holds no ssh-ed25519 key; add one with ssh-add, or name a key file.');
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
      const { key } = check(await answer({ env: other.env, match: 'bob@desktop' }), 'abc');
      expect(key.toString('base64')).toContain(bob.line.split(' ')[1]!);
    });

    it('applies the match in the configured agent too, and keeps the first error', async () => {
      await expect(answer({ env: empty.env, match: 'carol' })).rejects.toThrow(
        'ssh-add failed: The agent has no identities.',
      );
      await expect(answer({ env: other.env, match: 'carol' })).rejects.toThrow(
        'ssh-agent holds no ssh-ed25519 key with "carol" in its line; check ssh-add -L, or name a key file.',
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
