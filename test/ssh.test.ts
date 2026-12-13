import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { certificateFingerprint, makeCertificate } from '../src/certificate.js';
import { sshAnswer } from '../src/ssh-answer.js';
import {
  cachedKeys,
  checkLogin,
  githubKeys,
  isLogin,
  parseKeys,
  REFUSED,
  signedMessage,
  sshVerifier,
  verifySignature,
  withSsh,
} from '../src/ssh.js';
import { hasOpenSsh, keysOf, makeKey, SKIPPED, temporaryDirectory, type TestKey } from './helpers/ssh.js';

// A string of the SSH wire encoding, and the fields of one.
const field = (value: Buffer | string): Buffer => {
  const bytes = Buffer.from(value);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
};
const uint32 = (value: number): Buffer => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};

// The fields of an SSHSIG blob, so that a test can change one and put them back together.
function split(blob: Buffer) {
  let offset = 6 + 4;
  const next = () => {
    const length = blob.readUInt32BE(offset);
    const value = blob.subarray(offset + 4, offset + 4 + length);
    offset += 4 + length;
    return value;
  };
  return { publicKey: next(), namespace: next(), reserved: next(), hash: next(), signature: next() };
}

type Parts = ReturnType<typeof split>;
const assemble = (parts: Parts, version = 1, magic = 'SSHSIG'): Buffer =>
  Buffer.concat([
    Buffer.from(magic),
    uint32(version),
    field(parts.publicKey),
    field(parts.namespace),
    field(parts.reserved),
    field(parts.hash),
    field(parts.signature),
  ]);

const dir = temporaryDirectory();
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('logins', () => {
  it('are GitHub logins: letters and digits joined by single hyphens, up to 39 characters', () => {
    for (const login of ['dblock', 'DBlock', 'a', 'octo-cat', 'a1-b2-c3', 'a'.repeat(39)])
      expect(isLogin(login)).toBe(true);
    for (const login of ['', '-a', 'a-', 'a--b', 'a b', 'a_b', 'a'.repeat(40), 'a:b', 'a@b', 7, undefined]) {
      expect(isLogin(login)).toBe(false);
    }
  });

  it('are kept in lower case, and checked with a sentence', () => {
    expect(checkLogin('DBlock')).toBe('dblock');
    expect(() => checkLogin('a b')).toThrow(
      '"a b" is not a GitHub login, which is letters and digits joined by hyphens.',
    );
  });
});

describe('the keys of a login', () => {
  const ed = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEJhzA1SUeXOSUQRdA7SdV6+7fGdcGUm+cAAcXdgw3oL comment';

  it('are the ssh-ed25519 lines of the list that GitHub gives, and nothing else', () => {
    const text = [
      ed,
      'ssh-rsa AAAAB3NzaC1yc2E= old',
      'sk-ssh-ed25519@openssh.com AAAA token',
      '',
      'junk',
      'ssh-ed25519 not*base64',
    ].join('\n');
    const keys = parseKeys(text);
    expect(keys).toHaveLength(1);
    expect(keys[0]!.subarray(4, 15).toString()).toBe('ssh-ed25519');
    expect(parseKeys('')).toEqual([]);
  });

  it('are fetched from github.com with a timeout, and an error answer is an error', async () => {
    const urls: string[] = [];
    const signals: unknown[] = [];
    const fetcher = githubKeys({
      fetch: (async (url: string, init: RequestInit) => {
        urls.push(url);
        signals.push(init.signal);
        return url.includes('missing')
          ? new Response('Not Found', { status: 404 })
          : new Response(`${ed}\n`, { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(await fetcher('dblock')).toHaveLength(1);
    expect(urls).toEqual(['https://github.com/dblock.keys']);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    await expect(fetcher('missing')).rejects.toThrow('GitHub answered 404 when asked for the keys of missing.');
  });

  it('give up when GitHub is slow', async () => {
    const fetcher = githubKeys({
      timeoutMs: 20,
      url: 'https://example.com/{login}.keys',
      fetch: ((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(new Error('The operation timed out.')));
        })) as unknown as typeof fetch,
    });
    await expect(fetcher('dblock')).rejects.toThrow('The operation timed out.');
  });

  it('are remembered for a minute per login, and a failure is not remembered', async () => {
    let now = 1_000;
    let calls = 0;
    let fail = true;
    const keys = cachedKeys(
      async () => {
        calls += 1;
        if (fail) throw new Error('Down.');
        return [Buffer.from('a')];
      },
      60_000,
      () => now,
    );
    await expect(keys('dblock')).rejects.toThrow('Down.');
    fail = false;
    expect(await keys('dblock')).toHaveLength(1);
    expect(await keys('dblock')).toHaveLength(1);
    expect(calls).toBe(2);
    await keys('octocat');
    expect(calls).toBe(3);
    now += 59_999;
    await keys('dblock');
    expect(calls).toBe(3);
    now += 2;
    await keys('dblock');
    expect(calls).toBe(4);
  });
});

describe('the message that is signed', () => {
  it('names the challenge, the service and the certificate of the gate', () => {
    expect(signedMessage('abc', 'db', 'f00d')).toBe('abc\ndb\nf00d\n');
  });
});

describe.skipIf(!hasOpenSsh)(`signatures of OpenSSH (${SKIPPED})`, () => {
  const cert = makeCertificate().then((made) => made.cert);
  let alice: TestKey;
  let bob: TestKey;
  beforeAll(() => {
    alice = makeKey(dir, 'alice');
    bob = makeKey(dir, 'bob');
  });
  const context = async (service = 'db') => ({
    service,
    fingerprint: certificateFingerprint(await cert),
    authorized: false,
  });

  async function setup(allow = ['alice', 'bob']) {
    const logs: string[] = [];
    const keys = keysOf({ alice: [alice], bob: [bob] });
    return { logs, keys, verify: sshVerifier({ allow, keys, log: (line) => logs.push(line) }) };
  }

  const answer = async (key: TestKey, login = 'alice', challenge = 'abc', service = 'db', pem?: string) =>
    sshAnswer({ login, service, cert: pem ?? (await cert), key: key.file })(challenge);

  it('are verified in pure Node against the keys that GitHub lists, for the login that signed', async () => {
    const { verify } = await setup();
    await expect(verify(await answer(alice), 'abc', await context())).resolves.toMatchObject({ login: 'alice' });
    await expect(verify(await answer(bob, 'bob'), 'abc', await context())).resolves.toMatchObject({ login: 'bob' });
    // Logins are not case sensitive.
    await expect(verify(await answer(alice, 'Alice'), 'abc', await context())).resolves.toMatchObject({
      login: 'alice',
    });
  });

  it('are refused with one sentence, whatever is wrong, and the log has the reason', async () => {
    const { verify, logs, keys } = await setup(['alice']);
    const other = await makeCertificate();
    const wrongs: [string, Promise<string>, string, string?][] = [
      ['the challenge', answer(alice, 'alice', 'abc'), 'def'],
      ['the service', answer(alice, 'alice', 'abc', 'cache'), 'abc'],
      ['the certificate', answer(alice, 'alice', 'abc', 'db', other.cert), 'abc'],
      ["another person's key", answer(bob, 'alice'), 'abc'],
      ['a login that is not allowed', answer(bob, 'bob'), 'abc'],
      ['a login with no keys', answer(alice, 'carol'), 'abc'],
    ];
    for (const [, signed, challenge] of wrongs) {
      await expect(verify(await signed, challenge, await context())).rejects.toThrow(REFUSED);
    }
    expect(logs).toEqual([
      expect.stringContaining('The signature does not match the message.'),
      expect.stringContaining('The signature does not match the message.'),
      expect.stringContaining('The signature does not match the message.'),
      expect.stringContaining('The key is not one of the keys of alice.'),
      expect.stringContaining('"bob" is not allowed.'),
      expect.stringContaining('"carol" is not allowed.'),
    ]);
    expect(logs.every((line) => line.startsWith('Refused an ssh answer: '))).toBe(true);
    // Only the allowed login's keys were looked up.
    expect(keys.calls).toEqual(['alice']);
  });

  it('are refused when GitHub has no keys for the login, or cannot be asked', async () => {
    const logs: string[] = [];
    const verify = sshVerifier({
      allow: ['alice', 'dave'],
      keys: keysOf({ alice: [] }),
      log: (line) => logs.push(line),
    });
    await expect(verify(await answer(alice), 'abc', await context())).rejects.toThrow(REFUSED);
    await expect(verify(await answer(alice, 'dave'), 'abc', await context())).rejects.toThrow(REFUSED);
    expect(logs).toEqual([
      'Refused an ssh answer: The key is not one of the keys of alice.',
      'Refused an ssh answer: GitHub answered 404 when asked for the keys of dave.',
    ]);
  });

  it('are refused on a gate that has no certificate to bind them to', async () => {
    const { verify, logs } = await setup();
    await expect(verify(await answer(alice), 'abc', { service: 'db', authorized: false })).rejects.toThrow(REFUSED);
    expect(logs[0]).toContain('The gate does not speak TLS');
  });

  it('are refused when they are not of the form ssh:<login>:<signature>', async () => {
    const { verify, logs } = await setup();
    const good = await answer(alice);
    const blob = good.split(':')[2]!;
    for (const bad of [
      'ssh:',
      'ssh:alice',
      'ssh:alice:',
      `${good}:extra`,
      'ssh:alice:not base64!',
      `ssh:a b:${blob}`,
    ]) {
      await expect(verify(bad, 'abc', await context())).rejects.toThrow(REFUSED);
    }
    expect(logs).toHaveLength(6);
    expect(logs.slice(0, 4).every((line) => line.endsWith('The answer is not ssh:<login>:<signature>.'))).toBe(true);
  });

  it('are refused when the blob is cut short, or is not a signature at all', async () => {
    const { verify } = await setup();
    const blob = Buffer.from((await answer(alice)).split(':')[2]!, 'base64');
    for (const bad of [
      Buffer.alloc(0),
      blob.subarray(0, 3),
      blob.subarray(0, 12),
      blob.subarray(0, 40),
      blob.subarray(0, blob.length - 1),
    ]) {
      await expect(verify(`ssh:alice:${bad.toString('base64')}`, 'abc', await context())).rejects.toThrow(REFUSED);
    }
    expect(() => verifySignature(Buffer.from('ssh-ed25519 something'), 'x')).toThrow(
      'The signature is not an SSHSIG signature.',
    );
    expect(() => verifySignature(blob.subarray(0, 12), 'x')).toThrow('The signature is cut short.');
    expect(() => verifySignature(blob.subarray(0, 7), 'x')).toThrow('The signature is cut short.');
    expect(() => verifySignature(Buffer.concat([blob, Buffer.from('x')]), 'x')).toThrow(
      'The signature has bytes after its last field.',
    );
  });

  describe('that are made wrong', () => {
    async function blobAndMessage() {
      const fingerprint = certificateFingerprint(await cert);
      const text = signedMessage('abc', 'db', fingerprint);
      const blob = Buffer.from((await answer(alice)).split(':')[2]!, 'base64');
      return { blob, text, parts: split(blob) };
    }

    it('pass when nothing is changed, which shows that the changes below are what fails them', async () => {
      const { blob, text, parts } = await blobAndMessage();
      expect(verifySignature(blob, text)).toEqual(parts.publicKey);
      expect(verifySignature(assemble(parts), text)).toEqual(parts.publicKey);
    });

    it('are refused for another namespace, such as one that signs a commit', async () => {
      const { text, parts } = await blobAndMessage();
      const file = join(dir, 'other-namespace');
      writeFileSync(file, text);
      execFileSync('ssh-keygen', ['-Y', 'sign', '-n', 'git', '-f', alice.file, file], { stdio: 'ignore' });
      const armored = readFileSync(`${file}.sig`, 'utf8');
      const blob = Buffer.from(
        armored
          .split('\n')
          .filter((line) => !line.startsWith('-----'))
          .join(''),
        'base64',
      );
      expect(split(blob).namespace.toString()).toBe('git');
      expect(() => verifySignature(blob, text)).toThrow('The signature is for the namespace "git".');
      expect(parts.namespace.toString()).toBe('actions-tunnel');
    });

    it('are refused for another version, magic, hash or a type that is not ssh-ed25519', async () => {
      const { text, parts } = await blobAndMessage();
      expect(() => verifySignature(assemble(parts, 2), text)).toThrow(
        'The signature has a version that is not supported.',
      );
      expect(() => verifySignature(assemble(parts, 1, 'SSHSIX'), text)).toThrow(
        'The signature is not an SSHSIG signature.',
      );
      expect(() => verifySignature(assemble({ ...parts, hash: Buffer.from('md5') }), text)).toThrow(
        'The hash md5 is not supported.',
      );
      const signature = Buffer.concat([field('ssh-rsa'), field(Buffer.alloc(64))]);
      expect(() => verifySignature(assemble({ ...parts, signature }), text)).toThrow(
        'The signature is not an ssh-ed25519 signature.',
      );
      const wrongKey = Buffer.concat([field('ssh-ed25519'), field(Buffer.alloc(31))]);
      expect(() => verifySignature(assemble({ ...parts, publicKey: wrongKey }), text)).toThrow(
        'The public key is not an ssh-ed25519 key.',
      );
      const trailing = Buffer.concat([parts.publicKey, Buffer.from('x')]);
      expect(() => verifySignature(assemble({ ...parts, publicKey: trailing }), text)).toThrow(
        'The signature has bytes after its last field.',
      );
    });

    it('are refused for key types that are not supported, with the reason, such as a hardware key', async () => {
      const { text, parts } = await blobAndMessage();
      const kinds: [string, string][] = [
        [
          'sk-ssh-ed25519@openssh.com',
          'The key type sk-ssh-ed25519@openssh.com is not supported, since its signatures cannot be checked here; use an ssh-ed25519 or ssh-rsa key.',
        ],
        [
          'ecdsa-sha2-nistp256',
          'The key type ecdsa-sha2-nistp256 is not supported; use an ssh-ed25519 or ssh-rsa key.',
        ],
      ];
      for (const [type, reason] of kinds) {
        const publicKey = Buffer.concat([field(type), field(Buffer.alloc(32))]);
        expect(() => verifySignature(assemble({ ...parts, publicKey }), text)).toThrow(reason);
      }
    });

    it('are refused when a key that signs is not the key of the message', async () => {
      const { text, parts } = await blobAndMessage();
      // A signature that is well formed, from a key that signs another message.
      const { privateKey, publicKey } = generateKeyPairSync('ed25519');
      const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url');
      const data = Buffer.concat([
        Buffer.from('SSHSIG'),
        field(parts.namespace),
        field(parts.reserved),
        field(parts.hash),
        field(createHash('sha512').update('something else').digest()),
      ]);
      const signature = Buffer.concat([field('ssh-ed25519'), field(sign(null, data, privateKey))]);
      const forged = assemble({ ...parts, publicKey: Buffer.concat([field('ssh-ed25519'), field(raw)]), signature });
      expect(() => verifySignature(forged, text)).toThrow('The signature does not match the message.');
    });

    it('are accepted with a hash of sha256 too, which ssh-keygen can be asked for', async () => {
      const { text } = await blobAndMessage();
      const file = join(dir, 'sha256');
      writeFileSync(file, text);
      execFileSync(
        'ssh-keygen',
        ['-Y', 'sign', '-n', 'actions-tunnel', '-O', 'hashalg=sha256', '-f', alice.file, file],
        { stdio: 'ignore' },
      );
      const armored = readFileSync(`${file}.sig`, 'utf8');
      const blob = Buffer.from(
        armored
          .split('\n')
          .filter((line) => !line.startsWith('-----'))
          .join(''),
        'base64',
      );
      expect(split(blob).hash.toString()).toBe('sha256');
      expect(verifySignature(blob, text)).toEqual(split(blob).publicKey);
    });
  });

  it('are checked by ssh-keygen itself, so the format that Node checks is the real one', async () => {
    const text = signedMessage('abc', 'db', certificateFingerprint(await cert));
    const file = join(dir, 'real');
    writeFileSync(file, text);
    const signature = (await answer(alice)).split(':')[2]!;
    writeFileSync(
      `${file}.sig`,
      `-----BEGIN SSH SIGNATURE-----\n${signature.match(/.{1,70}/g)!.join('\n')}\n-----END SSH SIGNATURE-----\n`,
    );
    const allowed = join(dir, 'allowed');
    writeFileSync(allowed, `alice namespaces="actions-tunnel" ${alice.line}\n`);
    const output = execFileSync(
      'ssh-keygen',
      ['-Y', 'verify', '-f', allowed, '-I', 'alice', '-n', 'actions-tunnel', '-s', `${file}.sig`],
      { input: text },
    ).toString();
    expect(output).toContain('Good "actions-tunnel" signature for alice');
  });
});

describe('withSsh', () => {
  it('sends ssh answers to the ssh verifier and every other answer to the verifier of auth', async () => {
    const seen: string[] = [];
    const verify = withSsh(
      async (answer) => void seen.push(`base ${answer}`),
      async (answer) => void seen.push(`ssh ${answer}`),
    );
    const context = { service: 'db', authorized: false };
    await verify('ssh:a:b', 'c', context);
    await verify('certificate', 'c', context);
    await verify('eyJ', 'c', context);
    expect(seen).toEqual(['ssh ssh:a:b', 'base certificate', 'base eyJ']);
  });
});
