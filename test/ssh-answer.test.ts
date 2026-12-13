import { execFileSync } from 'node:child_process';
import { chmodSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { certificateFingerprint, makeCertificate } from '../src/certificate.js';
import { sshAnswer } from '../src/ssh-answer.js';
import { signedMessage, verifySignature } from '../src/ssh.js';
import { hasOpenSsh, makeKey, SKIPPED, startAgent, temporaryDirectory, type TestKey } from './helpers/ssh.js';

const dir = temporaryDirectory();
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe.skipIf(!hasOpenSsh)(`sshAnswer with ssh-keygen (${SKIPPED})`, () => {
  let alice: TestKey;
  let bob: TestKey;
  let cert: string;
  beforeAll(async () => {
    alice = makeKey(dir, 'alice', 'ed25519', 'alice@laptop');
    bob = makeKey(dir, 'bob', 'ed25519', 'bob@desktop');
    cert = (await makeCertificate()).cert;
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
        sshAnswer({ login: 'alice', service: 'db', cert, env: agent.env, match: 'carol' })('abc'),
      ).rejects.toThrow(
        'ssh-agent holds no ssh-ed25519 key with "carol" in its line; check ssh-add -L, or name a key file.',
      );
    });

    it('says so when the agent has no keys, or none of the type that the gate checks', async () => {
      const rsa = makeKey(dir, 'agent-rsa', 'rsa');
      const empty = await startAgent(temporaryDirectory(), []);
      try {
        await expect(sshAnswer({ login: 'alice', service: 'db', cert, env: empty.env })('abc')).rejects.toThrow(
          'ssh-add failed: The agent has no identities.',
        );
        execFileSync('ssh-add', ['-q', rsa.file], { env: empty.env });
        await expect(sshAnswer({ login: 'alice', service: 'db', cert, env: empty.env })('abc')).rejects.toThrow(
          'ssh-agent holds no ssh-ed25519 key; add one with ssh-add, or name a key file.',
        );
      } finally {
        empty.stop();
      }
    });
  });

  it('says so when there is no agent, or no key in it', async () => {
    const env = { ...process.env, SSH_AUTH_SOCK: join(dir, 'nothing.sock') };
    await expect(sshAnswer({ login: 'alice', service: 'db', cert, env })('abc')).rejects.toThrow(
      /^ssh-add failed: .+\.$/,
    );
    await expect(
      sshAnswer({ login: 'alice', service: 'db', cert, env, add: join(dir, 'none') })('abc'),
    ).rejects.toThrow('which is part of OpenSSH; install it.');
  });
});
