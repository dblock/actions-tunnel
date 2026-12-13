import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { certificateFingerprint, makeCertificate } from '../src/certificate.js';
import { sshAnswer } from '../src/ssh-answer.js';
import {
  keyFingerprint,
  MIN_RSA_BITS,
  NAMESPACE,
  parseKeys,
  parsePublicKey,
  REFUSED,
  signedMessage,
  sshVerifier,
  verifySignature,
} from '../src/ssh.js';
import { hasOpenSsh, keysOf, makeKey, SKIPPED, temporaryDirectory, type TestKey } from './helpers/ssh.js';

const dir = temporaryDirectory();
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const field = (value: Buffer | string): Buffer => {
  const bytes = Buffer.from(value);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
};
const blobOf = (key: TestKey): Buffer => Buffer.from(key.line.split(' ')[1]!, 'base64');

// An ssh-rsa public key blob with the given exponent and modulus, which are written as they are given.
const rsaBlob = (exponent: Buffer, modulus: Buffer): Buffer =>
  Buffer.concat([field('ssh-rsa'), field(exponent), field(modulus)]);
const positive = (bytes: Buffer): Buffer => Buffer.concat([Buffer.from([0]), bytes]);

describe('public keys', () => {
  it('read ssh-ed25519 keys, and ssh-rsa keys of 2048 bits or more', () => {
    const modulus = Buffer.alloc(256, 0xff);
    modulus[255] = 0xfd;
    const key = parsePublicKey(rsaBlob(Buffer.from([1, 0, 1]), positive(modulus)));
    expect(key).toMatchObject({ type: 'ssh-rsa', bits: 2048 });
    expect(parsePublicKey(Buffer.concat([field('ssh-ed25519'), field(Buffer.alloc(32, 1))])).type).toBe('ssh-ed25519');
    expect(MIN_RSA_BITS).toBe(2048);
  });

  it('refuse an ssh-rsa key of fewer than 2048 bits, or of more than 16384', () => {
    const small = Buffer.alloc(255, 0xff);
    small[254] = 0xfd;
    expect(() => parsePublicKey(rsaBlob(Buffer.from([1, 0, 1]), positive(small)))).toThrow(
      'The ssh-rsa key has 2040 bits, and at least 2048 are needed.',
    );
    const huge = Buffer.alloc(2049, 0xff);
    expect(() => parsePublicKey(rsaBlob(Buffer.from([1, 0, 1]), positive(huge)))).toThrow(
      'The ssh-rsa key has 16392 bits, and at most 16384 are allowed.',
    );
    expect(() => parsePublicKey(rsaBlob(Buffer.from([1, 0, 1]), Buffer.alloc(0)))).toThrow('has 0 bits');
  });

  it('refuse an ssh-rsa key with a negative, even or tiny number', () => {
    const modulus = Buffer.alloc(256, 0xff);
    modulus[255] = 0xfd;
    const even = Buffer.from(modulus);
    even[255] = 0xfe;
    const exponent = Buffer.from([1, 0, 1]);
    expect(() => parsePublicKey(rsaBlob(exponent, modulus))).toThrow('The public key has a negative number.');
    expect(() => parsePublicKey(rsaBlob(Buffer.from([0x80]), positive(modulus)))).toThrow('negative');
    expect(() => parsePublicKey(rsaBlob(exponent, positive(even)))).toThrow('The public key is not an ssh-rsa key.');
    expect(() => parsePublicKey(rsaBlob(Buffer.from([2]), positive(modulus)))).toThrow('not an ssh-rsa key');
    expect(() => parsePublicKey(rsaBlob(Buffer.from([1]), positive(modulus)))).toThrow('not an ssh-rsa key');
    expect(() => parsePublicKey(rsaBlob(Buffer.alloc(0), positive(modulus)))).toThrow('not an ssh-rsa key');
    expect(() => parsePublicKey(Buffer.concat([rsaBlob(exponent, positive(modulus)), Buffer.from('x')]))).toThrow(
      'bytes after its last field',
    );
  });

  it('refuse the other types, with the reason', () => {
    expect(() => parsePublicKey(Buffer.concat([field('ecdsa-sha2-nistp256'), field('x')]))).toThrow(
      'The key type ecdsa-sha2-nistp256 is not supported; use an ssh-ed25519 or ssh-rsa key.',
    );
    expect(() => parsePublicKey(Buffer.concat([field('ssh-rsa-cert-v01@openssh.com'), field('x')]))).toThrow(
      'is not supported',
    );
  });
});

describe.skipIf(!hasOpenSsh)(`keys of OpenSSH (${SKIPPED})`, () => {
  let ed: TestKey;
  let rsa: TestKey;
  let small: TestKey;
  let ecdsa: TestKey;
  let cert: string;
  beforeAll(async () => {
    ed = makeKey(dir, 'ed', 'ed25519');
    rsa = makeKey(dir, 'rsa2048', 'rsa', 'rsa@example.com', 2048);
    small = makeKey(dir, 'rsa1024', 'rsa', 'small@example.com', 1024);
    ecdsa = makeKey(dir, 'ecdsa', 'ecdsa');
    cert = (await makeCertificate()).cert;
  });

  it('have the fingerprint that ssh-keygen prints', () => {
    for (const key of [ed, rsa]) {
      const printed = execFileSync('ssh-keygen', ['-lf', key.publicFile], { encoding: 'utf8' });
      expect(printed.split(' ')[1]).toBe(keyFingerprint(blobOf(key)));
    }
  });

  it('are listed by the parser when they are ssh-ed25519 or ssh-rsa of 2048 bits or more', () => {
    const lines = [ed, rsa, small, ecdsa].map((key) => key.line);
    lines.push('sk-ssh-ed25519@openssh.com AAAAGnNr token', 'ssh-rsa AAAA mismatched', 'ssh-rsa !!!', 'ssh-rsa');
    // A line that says ssh-rsa with the blob of an ssh-ed25519 key is not an ssh-rsa key.
    lines.push(`ssh-rsa ${ed.line.split(' ')[1]}`);
    expect(parseKeys(lines.join('\n'))).toEqual([blobOf(ed), blobOf(rsa)]);
  });

  describe('sign with ssh-keygen', () => {
    const answerOf = async (key: TestKey, challenge = 'abc', service = 'db') =>
      sshAnswer({ login: 'alice', service, cert, key: key.file })(challenge);
    const blobAndText = async (key: TestKey, challenge = 'abc') => ({
      blob: Buffer.from((await answerOf(key, challenge)).split(':')[2]!, 'base64'),
      text: signedMessage(challenge, 'db', certificateFingerprint(cert)),
    });
    const context = { service: 'db', fingerprint: '', authorized: false };

    it('an ssh-rsa signature that the gate accepts, made with rsa-sha2-512 and a SHA-512 hash', async () => {
      const { blob, text } = await blobAndText(rsa);
      expect(blob.toString('latin1')).toContain('rsa-sha2-512');
      expect(blob.toString('latin1')).toContain('sha512');
      expect(verifySignature(blob, text)).toEqual(blobOf(rsa));
    });

    it('an ssh-ed25519 signature that the gate accepts, with a SHA-512 hash too', async () => {
      const { blob, text } = await blobAndText(ed);
      expect(blob.toString('latin1')).toContain('sha512');
      expect(verifySignature(blob, text)).toEqual(blobOf(ed));
    });

    it('nothing for a key of fewer than 2048 bits, which fails before the gate sees it', async () => {
      await expect(answerOf(small)).rejects.toThrow(
        'The gate would not accept this key: The ssh-rsa key has 1024 bits, and at least 2048 are needed.',
      );
    });

    it('nothing for an ecdsa key', async () => {
      await expect(answerOf(ecdsa)).rejects.toThrow(
        'The key type ecdsa-sha2-nistp256 is not supported; use an ssh-ed25519 or ssh-rsa key.',
      );
    });

    it('a signature that fails when the message or its signature changes', async () => {
      const { blob, text } = await blobAndText(rsa);
      expect(() => verifySignature(blob, `${text}x`)).toThrow('The signature does not match the message.');
      const flipped = Buffer.from(blob);
      flipped[flipped.length - 1]! ^= 1;
      expect(() => verifySignature(flipped, text)).toThrow('The signature does not match the message.');
      // A signature of the wrong length is refused before it is checked.
      const head = blob.subarray(0, blob.length - (4 + 4 + 12 + 4 + 256));
      const short = Buffer.concat([head, field(Buffer.concat([field('rsa-sha2-512'), field(Buffer.alloc(255))]))]);
      expect(() => verifySignature(short, text)).toThrow('The signature does not match the message.');
    });

    describe('the gate', () => {
      const verifierFor = (people: Record<string, TestKey[]>, logs: string[] = []) =>
        sshVerifier({ allow: ['alice', 'bob'], keys: keysOf(people), log: (line) => logs.push(line) });
      const gate = async () => ({ service: 'db', fingerprint: certificateFingerprint(cert), authorized: false });

      it('accepts an RSA key that the login has, and an ed25519 key beside it', async () => {
        const verify = verifierFor({ alice: [ed, rsa], bob: [rsa] });
        await expect(verify(await answerOf(rsa), 'abc', await gate())).resolves.toMatchObject({ login: 'alice' });
        await expect(verify(await answerOf(ed), 'abc', await gate())).resolves.toMatchObject({ login: 'alice' });
      });

      it('refuses an RSA key that the login does not list, whoever else lists it', async () => {
        const logs: string[] = [];
        const verify = verifierFor({ alice: [ed], bob: [rsa] }, logs);
        await expect(verify(await answerOf(rsa), 'abc', await gate())).rejects.toThrow(REFUSED);
        expect(logs).toEqual(['Refused an ssh answer: The key is not one of the keys of alice.']);
      });

      it('refuses a signature for another challenge, service or gate', async () => {
        const verify = verifierFor({ alice: [rsa] });
        const answer = await answerOf(rsa);
        await expect(verify(answer, 'def', await gate())).rejects.toThrow(REFUSED);
        await expect(verify(answer, 'abc', { ...(await gate()), service: 'cache' })).rejects.toThrow(REFUSED);
        await expect(
          verify(answer, 'abc', { ...(await gate()), fingerprint: context.fingerprint || 'x' }),
        ).rejects.toThrow(REFUSED);
      });

      it('does not list a key of fewer than 2048 bits, so that a signature with it is refused', async () => {
        const verify = verifierFor({ alice: [small] });
        const forged = await blobAndText(rsa);
        await expect(verify(`ssh:alice:${forged.blob.toString('base64')}`, 'abc', await gate())).rejects.toThrow(
          REFUSED,
        );
      });
    });

    describe('forged signatures', () => {
      let privateKey: ReturnType<typeof createPrivateKey>;
      beforeAll(() => {
        // OpenSSL cannot read the OpenSSH format of a private key, so a copy is converted to PEM.
        const copy = join(dir, 'rsa-pem');
        copyFileSync(rsa.file, copy);
        execFileSync('ssh-keygen', ['-q', '-p', '-m', 'PEM', '-N', '', '-P', '', '-f', copy]);
        privateKey = createPrivateKey(readFileSync(copy));
      });

      // Builds an SSHSIG of a message, signed with the RSA key with the given digest, and says what it wants in the fields.
      const forge = (
        text: string,
        { digest = 'sha512', algorithm = 'rsa-sha2-512', hash = 'sha512', publicKey = blobOf(rsa) } = {},
      ): Buffer => {
        const data = Buffer.concat([
          Buffer.from('SSHSIG'),
          field(NAMESPACE),
          field(''),
          field(hash),
          field(
            createHash(hash === 'sha1' ? 'sha1' : hash)
              .update(text)
              .digest(),
          ),
        ]);
        const signature = sign(digest, data, privateKey);
        return Buffer.concat([
          Buffer.from('SSHSIG'),
          Buffer.from([0, 0, 0, 1]),
          field(publicKey),
          field(NAMESPACE),
          field(''),
          field(hash),
          field(Buffer.concat([field(algorithm), field(signature)])),
        ]);
      };
      const text = 'a message';

      it('are accepted when they are well made, as a control', () => {
        expect(verifySignature(forge(text), text)).toEqual(blobOf(rsa));
        expect(
          verifySignature(forge(text, { digest: 'sha256', algorithm: 'rsa-sha2-256', hash: 'sha256' }), text),
        ).toEqual(blobOf(rsa));
      });

      it('are refused when they use the legacy ssh-rsa signature, even if it is a good SHA-1 one', () => {
        const legacy = forge(text, { digest: 'sha1', algorithm: 'ssh-rsa' });
        expect(() => verifySignature(legacy, text)).toThrow(
          'The signature algorithm ssh-rsa is not accepted for an ssh-rsa key; it must be rsa-sha2-512 or rsa-sha2-256.',
        );
      });

      it('are refused when a SHA-1 signature carries the name rsa-sha2-512', () => {
        expect(() => verifySignature(forge(text, { digest: 'sha1' }), text)).toThrow(
          'The signature does not match the message.',
        );
        expect(() => verifySignature(forge(text, { digest: 'sha256' }), text)).toThrow(
          'The signature does not match the message.',
        );
      });

      it('are refused when they name the hash sha1, even if the signature is good', () => {
        expect(() => verifySignature(forge(text, { hash: 'sha1', digest: 'sha1' }), text)).toThrow(
          'The hash sha1 is not supported.',
        );
        expect(() =>
          verifySignature(forge(text, { hash: 'sha1', algorithm: 'ssh-rsa', digest: 'sha1' }), text),
        ).toThrow('The hash sha1 is not supported.');
      });

      it('are refused when the signature type does not fit the key type', async () => {
        // An ssh-ed25519 signature name on an RSA key, and an RSA signature name on an ssh-ed25519 key.
        expect(() => verifySignature(forge(text, { algorithm: 'ssh-ed25519' }), text)).toThrow(
          'The signature algorithm ssh-ed25519 is not accepted for an ssh-rsa key',
        );
        const edBlob = blobOf(ed);
        expect(() => verifySignature(forge(text, { publicKey: edBlob }), text)).toThrow(
          'The signature is not an ssh-ed25519 signature.',
        );
        // The signature of an ed25519 key under the blob of an RSA key is refused too.
        const real = await blobAndTextEd();
        const parts = real.blob.toString('latin1');
        expect(parts).toContain('ssh-ed25519');
        expect(() => verifySignature(swapKey(real.blob, blobOf(rsa)), real.text)).toThrow(
          'The signature algorithm ssh-ed25519 is not accepted for an ssh-rsa key',
        );
      });

      it('are refused when they were made in another namespace', () => {
        const other = forge(text).toString('latin1').replace(NAMESPACE, 'actions-tunnex');
        expect(() => verifySignature(Buffer.from(other, 'latin1'), text)).toThrow('is for the namespace');
      });

      it('are refused when another key of the same size signed under the blob of the listed key', async () => {
        const other = makeKey(dir, 'rsa-other', 'rsa');
        const answer = await sshAnswer({ login: 'alice', service: 'db', cert, key: other.file })('abc');
        const blob = Buffer.from(answer.split(':')[2]!, 'base64');
        const message = signedMessage('abc', 'db', certificateFingerprint(cert));
        expect(() => verifySignature(swapKey(blob, blobOf(rsa)), message)).toThrow(
          'The signature does not match the message.',
        );
      });

      async function blobAndTextEd() {
        const answer = await sshAnswer({ login: 'alice', service: 'db', cert, key: ed.file })('abc');
        return {
          blob: Buffer.from(answer.split(':')[2]!, 'base64'),
          text: signedMessage('abc', 'db', certificateFingerprint(cert)),
        };
      }

      // Replaces the public key of an SSHSIG with another one.
      function swapKey(blob: Buffer, publicKey: Buffer): Buffer {
        const rest = blob.subarray(6 + 4);
        const length = rest.readUInt32BE(0);
        return Buffer.concat([blob.subarray(0, 10), field(publicKey), rest.subarray(4 + length)]);
      }
    });
  });
});

writeFileSync(join(dir, '.keep'), '');
