import { createHash, createPublicKey, verify } from 'node:crypto';
import { message } from './client.js';
import { Refusal, type Identity } from './events.js';
import type { Verify } from './gate.js';

// People outside the run, such as someone on a laptop, prove who they are with the SSH key that they have on GitHub, and
// no secret leaves their machine. The client signs a message with `ssh-keygen -Y sign`, which can use an agent or a
// hardware token, and the gate checks the signature against the keys that GitHub lists for the login. The signature is
// the SSHSIG format of OpenSSH, which PROTOCOL.sshsig in the OpenSSH source describes.
//
// The signed message holds the gate's challenge, the service and the fingerprint of the gate's certificate, so a
// signature is good for one connection to one service of one gate, and nowhere else. The namespace keeps a signature
// that was made for another purpose, such as signing a commit, from being used here.

export const NAMESPACE = 'actions-tunnel';

const MAGIC = Buffer.from('SSHSIG');
const ED25519 = 'ssh-ed25519';
const RSA = 'ssh-rsa';

// The signature algorithms of an RSA key, and the hash that each uses. The legacy ssh-rsa signature, which uses SHA-1,
// is not one of them, so it is never accepted.
const RSA_SIGNATURES: Record<string, string> = { 'rsa-sha2-512': 'sha512', 'rsa-sha2-256': 'sha256' };

// What every refusal says to the client, whatever the reason, so that it learns nothing about who is allowed or why a
// proof failed. The host's log has the reason.
export const REFUSED = 'The ssh answer is not accepted.';

// A GitHub login is letters and digits with single hyphens between them, up to 39 characters.
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

export function isLogin(value: unknown): value is string {
  return typeof value === 'string' && LOGIN.test(value);
}

// Logins are not case sensitive, so they are kept in lower case.
export function checkLogin(login: string): string {
  if (!isLogin(login))
    throw new Error(`"${login}" is not a GitHub login, which is letters and digits joined by hyphens.`);
  return login.toLowerCase();
}

// The message that a client signs, which says which challenge, service and gate it answers.
export function signedMessage(challenge: string, service: string, fingerprint: string): string {
  return `${challenge}\n${service}\n${fingerprint}\n`;
}

// Reads the fields of an SSH wire encoding: four-byte lengths in network order, in front of strings.
class Reader {
  private offset = 0;

  constructor(private readonly bytes: Buffer) {}

  string(): Buffer {
    if (this.offset + 4 > this.bytes.length) throw new Error('The signature is cut short.');
    const length = this.bytes.readUInt32BE(this.offset);
    const end = this.offset + 4 + length;
    if (end > this.bytes.length) throw new Error('The signature is cut short.');
    const field = this.bytes.subarray(this.offset + 4, end);
    this.offset = end;
    return field;
  }

  uint32(): number {
    if (this.offset + 4 > this.bytes.length) throw new Error('The signature is cut short.');
    const value = this.bytes.readUInt32BE(this.offset);
    this.offset += 4;
    return value;
  }

  // Fails when bytes remain, since a signature has no more fields than these.
  done(): void {
    if (this.offset !== this.bytes.length) throw new Error('The signature has bytes after its last field.');
  }
}

const field = (value: Buffer | string): Buffer => {
  const bytes = typeof value === 'string' ? Buffer.from(value) : value;
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
};

export const MIN_RSA_BITS = 2048;
const MAX_RSA_BITS = 16384;

// A public key that the gate can check signatures of.
export type PublicKey =
  { type: 'ssh-ed25519'; key: Buffer } | { type: 'ssh-rsa'; exponent: Buffer; modulus: Buffer; bits: number };

// The bytes of an mpint without the zeros in front, and an error for a negative one.
function unsigned(value: Buffer): Buffer {
  if (value.length > 0 && (value[0]! & 0x80) !== 0) throw new Error('The public key has a negative number.');
  let start = 0;
  while (start < value.length && value[start] === 0) start++;
  return value.subarray(start);
}

// The bit length of a number, given as bytes without zeros in front.
const bitLength = (value: Buffer): number => (value.length === 0 ? 0 : value.length * 8 - Math.clz32(value[0]!) + 24);

// Reads a public key blob of the type ssh-ed25519, or of the type ssh-rsa with at least 2048 bits. It throws a sentence
// that says why for any other.
export function parsePublicKey(blob: Buffer): PublicKey {
  const reader = new Reader(blob);
  const type = reader.string().toString();
  if (type === ED25519) {
    const key = reader.string();
    reader.done();
    if (key.length !== 32) throw new Error('The public key is not an ssh-ed25519 key.');
    return { type, key };
  }
  if (type === RSA) {
    const exponent = unsigned(reader.string());
    const modulus = unsigned(reader.string());
    reader.done();
    const bits = bitLength(modulus);
    if (bits < MIN_RSA_BITS) {
      throw new Refusal(`The ssh-rsa key has ${bits} bits, and at least ${MIN_RSA_BITS} are needed.`, 'weak-rsa-key');
    }
    if (bits > MAX_RSA_BITS) {
      throw new Refusal(
        `The ssh-rsa key has ${bits} bits, and at most ${MAX_RSA_BITS} are allowed.`,
        'unsupported-key',
      );
    }
    if (
      (modulus[modulus.length - 1]! & 1) === 0 ||
      ((exponent[exponent.length - 1] ?? 0) & 1) === 0 ||
      bitLength(exponent) < 2
    )
      throw new Error('The public key is not an ssh-rsa key.');
    return { type, exponent, modulus, bits };
  }
  throw new Refusal(
    type.startsWith('sk-')
      ? `The key type ${type} is not supported, since its signatures cannot be checked here; use an ${ED25519} or ${RSA} key.`
      : `The key type ${type} is not supported; use an ${ED25519} or ${RSA} key.`,
    'unsupported-key',
  );
}

// The fingerprint of a public key blob, as ssh-add -l and ssh-keygen -l print it: SHA256: and the base64 of the SHA-256
// of the blob, without padding.
export function keyFingerprint(blob: Buffer): string {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`;
}

// Checks an SSHSIG signature of a message in this project's namespace, and returns the public key blob that made it,
// which the caller must then match against the keys of a person that it trusts. Throws a sentence that says why not.
export function verifySignature(blob: Buffer, text: string): Buffer {
  if (blob.length < MAGIC.length || !blob.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('The signature is not an SSHSIG signature.');
  }
  const outer = new Reader(blob.subarray(MAGIC.length));
  if (outer.uint32() !== 1) throw new Error('The signature has a version that is not supported.');
  const publicKey = outer.string();
  const namespace = outer.string();
  const reserved = outer.string();
  const hashName = outer.string().toString();
  const signature = outer.string();
  outer.done();
  if (namespace.toString() !== NAMESPACE) throw new Error(`The signature is for the namespace "${namespace}".`);
  if (hashName !== 'sha256' && hashName !== 'sha512') throw new Error(`The hash ${hashName} is not supported.`);
  const key = parsePublicKey(publicKey);
  const inner = new Reader(signature);
  const algorithm = inner.string().toString();
  const raw = inner.string();
  inner.done();
  const data = Buffer.concat([
    MAGIC,
    field(namespace),
    field(reserved),
    field(hashName),
    field(createHash(hashName).update(text).digest()),
  ]);
  // The signature must be of the type of the key, so that one kind of signature cannot stand in for another.
  let good: boolean;
  if (key.type === ED25519) {
    if (algorithm !== ED25519) throw new Error('The signature is not an ssh-ed25519 signature.');
    const publicObject = createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: key.key.toString('base64url') },
      format: 'jwk',
    });
    good = verify(null, data, publicObject, raw);
  } else {
    const digest = RSA_SIGNATURES[algorithm];
    if (digest === undefined) {
      throw new Error(
        `The signature algorithm ${algorithm} is not accepted for an ssh-rsa key; it must be rsa-sha2-512 or rsa-sha2-256.`,
      );
    }
    if (raw.length !== key.modulus.length) throw new Error('The signature does not match the message.');
    const publicObject = createPublicKey({
      key: { kty: 'RSA', n: key.modulus.toString('base64url'), e: key.exponent.toString('base64url') },
      format: 'jwk',
    });
    good = verify(digest, data, publicObject, raw);
  }
  if (!good) throw new Error('The signature does not match the message.');
  return publicKey;
}

// The public key blobs of the supported types in the text of an authorized_keys file, as GitHub lists a person's keys:
// ssh-ed25519 keys, and ssh-rsa keys of at least 2048 bits. It skips lines of other types, lines that are not keys, and
// lines whose key does not read as the type that the line says.
export function parseKeys(text: string): Buffer[] {
  const blobs: Buffer[] = [];
  for (const line of text.split('\n')) {
    const [type, data] = line.trim().split(/\s+/);
    if ((type !== ED25519 && type !== RSA) || data === undefined || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) continue;
    const blob = Buffer.from(data, 'base64');
    try {
      if (parsePublicKey(blob).type !== type) continue;
    } catch {
      continue;
    }
    blobs.push(blob);
  }
  return blobs;
}

// Finds the keys that a login has, as public key blobs.
export type KeyFetcher = (login: string) => Promise<Buffer[]>;

export interface GithubKeysOptions {
  timeoutMs?: number;
  // The fetch to use, which tests replace.
  fetch?: typeof fetch;
  // Where the keys of a login are, with the login in place of `{login}`.
  url?: string;
}

// Reads the keys that a login has published on GitHub, at github.com/<login>.keys.
export function githubKeys(options: GithubKeysOptions = {}): KeyFetcher {
  const { timeoutMs = 5_000, fetch: get = fetch, url = 'https://github.com/{login}.keys' } = options;
  return async (login) => {
    const answer = await get(url.replace('{login}', login), { signal: AbortSignal.timeout(timeoutMs) });
    if (!answer.ok) throw new Error(`GitHub answered ${answer.status} when asked for the keys of ${login}.`);
    return parseKeys(await answer.text());
  };
}

// Remembers what a fetcher found for a minute, so that a burst of connections asks GitHub once. A failure is not kept.
export function cachedKeys(fetcher: KeyFetcher, ttlMs = 60_000, now: () => number = Date.now): KeyFetcher {
  const found = new Map<string, { expires: number; keys: Promise<Buffer[]> }>();
  return (login) => {
    const known = found.get(login);
    if (known !== undefined && known.expires > now()) return known.keys;
    const keys = fetcher(login);
    found.set(login, { expires: now() + ttlMs, keys });
    keys.catch(() => found.delete(login));
    return keys;
  };
}

export interface SshVerifierOptions {
  // The logins that may connect, in lower case.
  allow: string[];
  keys: KeyFetcher;
  // Where the reason for a refusal goes.
  log: (line: string) => void;
}

// Accepts `ssh:<login>:<signature>`, where the login is allowed, the signature is of this challenge, service and gate,
// and the key is one that the login has on GitHub. Every refusal says the same to the client.
export function sshVerifier({ allow, keys, log }: SshVerifierOptions): Verify {
  const allowed = new Set(allow);
  return async (answer, challenge, { service, fingerprint }) => {
    // What is known of who asks, which a refusal reports.
    const who: Identity = {};
    try {
      const [, login = '', encoded = '', ...rest] = answer.split(':');
      if (rest.length > 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
        throw new Refusal('The answer is not ssh:<login>:<signature>.', 'malformed-answer');
      if (isLogin(login)) who.login = login.toLowerCase();
      if (!isLogin(login) || !allowed.has(login.toLowerCase()))
        throw new Refusal(`"${login}" is not allowed.`, 'login-not-allowed');
      if (fingerprint === undefined)
        throw new Refusal('The gate does not speak TLS, so there is no certificate to bind to.', 'refused');
      let publicKey: Buffer;
      try {
        publicKey = verifySignature(Buffer.from(encoded, 'base64'), signedMessage(challenge, service, fingerprint));
      } catch (error) {
        throw error instanceof Refusal ? error : new Refusal(message(error), 'bad-signature');
      }
      who.fingerprint = keyFingerprint(publicKey);
      const owned = await keys(login.toLowerCase()).catch((error: unknown) => {
        throw new Refusal(message(error), 'keys-unavailable');
      });
      if (!owned.some((key) => key.equals(publicKey)))
        throw new Refusal(`The key is not one of the keys of ${login}.`, 'key-not-listed');
      return who;
    } catch (error) {
      log(`Refused an ssh answer: ${message(error)}`);
      // Everything above throws a Refusal, which says why.
      throw new Refusal(REFUSED, (error as Refusal).reason, who, { cause: error });
    }
  };
}

// Sends the answers of the form ssh:... to the ssh verifier, and every other answer to the verifier of the host's auth.
export function withSsh(base: Verify, ssh: Verify): Verify {
  return (answer, challenge, context) => (answer.startsWith('ssh:') ? ssh : base)(answer, challenge, context);
}
