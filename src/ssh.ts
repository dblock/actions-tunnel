import { createHash, createPublicKey, verify } from 'node:crypto';
import { message } from './client.js';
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

// The key of an ssh-ed25519 public key blob, and an error for the other types, which this version does not take.
function ed25519Key(blob: Buffer): Buffer {
  const reader = new Reader(blob);
  const type = reader.string().toString();
  if (type !== ED25519) {
    throw new Error(
      type.startsWith('sk-')
        ? `The key type ${type} is not supported, since its signatures cannot be checked here; use an ${ED25519} key.`
        : `The key type ${type} is not supported; use an ${ED25519} key.`,
    );
  }
  const key = reader.string();
  reader.done();
  if (key.length !== 32) throw new Error('The public key is not an ssh-ed25519 key.');
  return key;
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
  const key = ed25519Key(publicKey);
  const inner = new Reader(signature);
  if (inner.string().toString() !== ED25519) throw new Error('The signature is not an ssh-ed25519 signature.');
  const raw = inner.string();
  inner.done();
  const data = Buffer.concat([
    MAGIC,
    field(namespace),
    field(reserved),
    field(hashName),
    field(createHash(hashName).update(text).digest()),
  ]);
  const publicObject = createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: key.toString('base64url') },
    format: 'jwk',
  });
  if (!verify(null, data, publicObject, raw)) throw new Error('The signature does not match the message.');
  return publicKey;
}

// The ssh-ed25519 public key blobs in the text of an authorized_keys file, as GitHub lists a person's keys. It skips
// lines of other types and lines that are not keys.
export function parseKeys(text: string): Buffer[] {
  const blobs: Buffer[] = [];
  for (const line of text.split('\n')) {
    const [type, data] = line.trim().split(/\s+/);
    if (type !== ED25519 || data === undefined || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) continue;
    blobs.push(Buffer.from(data, 'base64'));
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
    try {
      const [, login = '', encoded = '', ...rest] = answer.split(':');
      if (rest.length > 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
        throw new Error('The answer is not ssh:<login>:<signature>.');
      if (!isLogin(login) || !allowed.has(login.toLowerCase())) throw new Error(`"${login}" is not allowed.`);
      if (fingerprint === undefined)
        throw new Error('The gate does not speak TLS, so there is no certificate to bind to.');
      const publicKey = verifySignature(Buffer.from(encoded, 'base64'), signedMessage(challenge, service, fingerprint));
      const owned = await keys(login.toLowerCase());
      if (!owned.some((key) => key.equals(publicKey))) throw new Error(`The key is not one of the keys of ${login}.`);
    } catch (error) {
      log(`Refused an ssh answer: ${message(error)}`);
      throw new Error(REFUSED, { cause: error });
    }
  };
}

// Sends the answers of the form ssh:... to the ssh verifier, and every other answer to the verifier of the host's auth.
export function withSsh(base: Verify, ssh: Verify): Verify {
  return (answer, challenge, context) => (answer.startsWith('ssh:') ? ssh : base)(answer, challenge, context);
}
