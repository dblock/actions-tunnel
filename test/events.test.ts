import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { makeCertificate, type Certificate } from '../src/certificate.js';
import { describeEvent, emitter, type AuthEvent, type ConnectionEvent, type TunnelEvent } from '../src/events.js';
import { openGate, openPassage, type Gate, type Passage } from '../src/gate.js';
import { certificateAnswer, certificateVerifier } from '../src/key.js';
import { sshAnswer } from '../src/ssh-answer.js';
import { NAMESPACE, signedMessage, sshVerifier } from '../src/ssh.js';
import { certificateFingerprint } from '../src/certificate.js';
import { ServiceClient, startService } from './helpers/service.js';
import { hasOpenSsh, keysOf, makeKey, SKIPPED, temporaryDirectory, type TestKey } from './helpers/ssh.js';

const service = await startService();
afterAll(() => service.close());
const dir = temporaryDirectory();
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).forEach((close) => close()));

// Every event of every test, and what each client sent, so that the last test can look for secrets in them.
const everything: TunnelEvent[] = [];
const sent: string[] = [];

describe.skipIf(!hasOpenSsh)(`the events of a gate with allowed logins (${SKIPPED})`, () => {
  let ed: TestKey;
  let rsa: TestKey;
  let small: TestKey;
  let ecdsa: TestKey;
  let mallory: TestKey;
  let certificate: Certificate;
  beforeAll(async () => {
    ed = makeKey(dir, 'ed', 'ed25519');
    rsa = makeKey(dir, 'rsa', 'rsa', 'rsa@example.com', 2048);
    small = makeKey(dir, 'small', 'rsa', 'small@example.com', 1024);
    ecdsa = makeKey(dir, 'ecdsa', 'ecdsa');
    mallory = makeKey(dir, 'mallory', 'ed25519');
    certificate = await makeCertificate();
  });

  const fingerprintOf = (key: TestKey) => {
    const out = execFileSync('ssh-keygen', ['-lf', key.publicFile], { encoding: 'utf8' });
    return out.split(' ')[1]!;
  };

  // A real gate in front of the service, with allowed logins alice, bob and carol, and what GitHub lists for them.
  async function setup() {
    const events: TunnelEvent[] = [];
    const verify = sshVerifier({
      allow: ['alice', 'bob', 'carol'],
      keys: keysOf({ alice: [ed, rsa], bob: [rsa] }),
      log: () => undefined,
    });
    const gate: Gate = await openGate({ db: service.endpoint }, verify, {
      certificate,
      timeoutMs: 2_000,
      onEvent: (event) => {
        events.push(event);
        everything.push(event);
      },
    });
    closers.push(() => gate.close());
    const passage = async (answer: (challenge: string) => Promise<string>): Promise<Passage> => {
      const opened = await openPassage(
        { host: '127.0.0.1', port: gate.port },
        'db',
        async (challenge) => {
          const text = await answer(challenge);
          sent.push(challenge, text);
          return text;
        },
        { trust: certificate.cert, timeoutMs: 2_000 },
      );
      closers.push(() => opened.close());
      return opened;
    };
    const as = (login: string, key: TestKey, service = 'db') =>
      passage((challenge) => sshAnswer({ login, service, cert: certificate.cert, key: key.file })(challenge));
    return { events, passage, as };
  }

  // An answer that ssh-keygen signs, whatever the gate thinks of the key, which sshAnswer refuses to make for a weak key.
  let counter = 0;
  const forged = (key: TestKey, login: string) => async (challenge: string) => {
    const file = join(dir, `forged-${counter++}`);
    writeFileSync(file, signedMessage(challenge, 'db', certificateFingerprint(certificate.cert)));
    execFileSync('ssh-keygen', ['-q', '-Y', 'sign', '-n', NAMESPACE, '-f', key.file, file]);
    const signature = readFileSync(`${file}.sig`, 'utf8')
      .split('\n')
      .filter((line) => line !== '' && !line.startsWith('-----'))
      .join('');
    return `ssh:${login}:${signature}`;
  };

  const auths = (events: TunnelEvent[]) => events.filter((event): event is AuthEvent => event.type === 'auth');

  it('says that an ed25519 key and an RSA key were accepted, with the login and the fingerprint of the key', async () => {
    const { events, as } = await setup();
    await (await as('alice', ed)).check();
    await (await as('Alice', rsa)).check();
    expect(auths(events)).toEqual([
      { type: 'auth', accepted: true, login: 'alice', fingerprint: fingerprintOf(ed) },
      { type: 'auth', accepted: true, login: 'alice', fingerprint: fingerprintOf(rsa) },
    ]);
  });

  it('says why each refusal happened, with the login when it is known and a stable code', async () => {
    const { events, passage, as } = await setup();
    const refusals: [string, () => Promise<Passage>, Omit<AuthEvent, 'type' | 'accepted'>][] = [
      ['a login that is not allowed', () => as('mallory', mallory), { login: 'mallory', reason: 'login-not-allowed' }],
      [
        'a key that the login does not list',
        () => as('alice', mallory),
        { login: 'alice', fingerprint: fingerprintOf(mallory), reason: 'key-not-listed' },
      ],
      ['a signature for another service', () => as('alice', ed, 'cache'), { login: 'alice', reason: 'bad-signature' }],
      [
        'an ssh-rsa key of 1024 bits',
        () => passage(forged(small, 'alice')),
        { login: 'alice', reason: 'weak-rsa-key' },
      ],
      ['an ecdsa key', () => passage(forged(ecdsa, 'alice')), { login: 'alice', reason: 'unsupported-key' }],
      [
        'a login without keys on GitHub',
        () => as('carol', ed),
        { login: 'carol', fingerprint: fingerprintOf(ed), reason: 'keys-unavailable' },
      ],
      [
        'an answer that is not ssh:login:signature',
        () => passage(async () => 'ssh:alice'),
        { reason: 'malformed-answer' },
      ],
      ['a login that is not a login', () => passage(async () => 'ssh:-x-:AAAA'), { reason: 'login-not-allowed' }],
    ];
    for (const [, open, expected] of refusals) {
      await expect((await open()).check()).rejects.toThrow('The ssh answer is not accepted.');
      expect(auths(events).at(-1)).toEqual({ type: 'auth', accepted: false, ...expected });
    }
    expect(auths(events)).toHaveLength(refusals.length);
    // A refusal is not a connection.
    expect(events.filter((event) => event.type === 'connection')).toEqual([]);
  });

  it('opens and closes a connection with the service, the login, the time and the bytes that passed', async () => {
    const { events, as } = await setup();
    const passage = await as('alice', rsa);
    const client = await ServiceClient.open(passage, 5_000);
    expect(await client.ask('hello')).toBe('echo: hello');
    client.close();
    await expect.poll(() => events.filter((event) => event.type === 'connection').length, { timeout: 5_000 }).toBe(2);
    const [open, close] = events.filter((event): event is ConnectionEvent => event.type === 'connection');
    expect(open).toEqual({ type: 'connection', state: 'open', service: 'db', login: 'alice' });
    expect(close).toEqual({
      type: 'connection',
      state: 'close',
      service: 'db',
      login: 'alice',
      durationMs: expect.any(Number),
      // The line that the client sent, and the banner and the echo that came back.
      bytesIn: 'hello\n'.length,
      bytesOut: 'service ready\n'.length + 'echo: hello\n'.length,
    });
    expect(close!.durationMs).toBeGreaterThanOrEqual(0);
    // The events come in the order of the connection: the answer, the opening, the closing.
    expect(events.map((event) => event.type)).toEqual(['auth', 'connection', 'connection']);
  });

  it('keeps working when the handler throws or rejects', async () => {
    for (const onEvent of [
      () => {
        throw new Error('The handler failed.');
      },
      () => Promise.reject(new Error('The handler failed.')),
    ]) {
      const verify = sshVerifier({ allow: ['alice'], keys: keysOf({ alice: [ed] }), log: () => undefined });
      const gate = await openGate({ db: service.endpoint }, verify, { certificate, timeoutMs: 2_000, onEvent });
      closers.push(() => gate.close());
      const opened = await openPassage(
        { host: '127.0.0.1', port: gate.port },
        'db',
        sshAnswer({ login: 'alice', service: 'db', cert: certificate.cert, key: ed.file }),
        { trust: certificate.cert, timeoutMs: 2_000 },
      );
      closers.push(() => opened.close());
      const client = await ServiceClient.open(opened, 5_000);
      expect(await client.ask('still here')).toBe('echo: still here');
      client.close();
    }
  });
});

describe('the events of a gate for the jobs of a run', () => {
  it('says that a certificate was accepted, without a login, and refused with the code no-certificate', async () => {
    const certificate = await makeCertificate();
    const events: TunnelEvent[] = [];
    // The gate asks for no client certificate, so a client that answers `certificate` has not shown one.
    const gate = await openGate({ db: service.endpoint }, certificateVerifier, {
      certificate,
      timeoutMs: 2_000,
      onEvent: (event) => void events.push(event),
    });
    closers.push(() => gate.close());
    const passage = await openPassage({ host: '127.0.0.1', port: gate.port }, 'db', certificateAnswer, {
      trust: certificate.cert,
      timeoutMs: 2_000,
    });
    closers.push(() => passage.close());
    await expect(passage.check()).rejects.toThrow('The client did not show the certificate of this run.');
    const wrong = await openPassage({ host: '127.0.0.1', port: gate.port }, 'db', async () => 'nonsense', {
      trust: certificate.cert,
      timeoutMs: 2_000,
    });
    closers.push(() => wrong.close());
    await expect(wrong.check()).rejects.toThrow('did not answer with the certificate');
    expect(events).toEqual([
      { type: 'auth', accepted: false, reason: 'no-certificate' },
      { type: 'auth', accepted: false, reason: 'no-certificate' },
    ]);
  });

  it('gives the code refused to an error that has no code, and malformed-answer to a line without a space', async () => {
    const events: TunnelEvent[] = [];
    const gate = await openGate(
      { db: service.endpoint },
      async (answer) => {
        if (answer !== 'right') throw new Error('Wrong.');
      },
      { timeoutMs: 2_000, onEvent: (event) => void events.push(event) },
    );
    closers.push(() => gate.close());
    const wrong = await openPassage({ host: '127.0.0.1', port: gate.port }, 'db', async () => 'wrong', {
      timeoutMs: 2_000,
    });
    closers.push(() => wrong.close());
    await expect(wrong.check()).rejects.toThrow('Wrong.');
    // An answer of nothing sends the service and a space, and the gate sees an answer that is empty, not a missing space.
    const { connect } = await import('node:net');
    const socket = connect(gate.port, '127.0.0.1');
    socket.resume();
    socket.write('nospace\n');
    await new Promise((resolve) => socket.once('close', resolve));
    expect(events).toEqual([
      { type: 'auth', accepted: false, reason: 'refused' },
      { type: 'auth', accepted: false, reason: 'malformed-answer' },
    ]);
  });
});

describe('describeEvent and emitter', () => {
  it('describe each event in one sentence, and say nothing of a key', () => {
    const lines = (
      [
        { type: 'auth', accepted: true, login: 'alice', fingerprint: 'SHA256:abc' },
        { type: 'auth', accepted: true },
        { type: 'auth', accepted: false, login: 'mallory', reason: 'login-not-allowed' },
        { type: 'auth', accepted: false },
        { type: 'connection', state: 'open', service: 'db', login: 'alice' },
        { type: 'connection', state: 'open' },
        {
          type: 'connection',
          state: 'close',
          service: 'db',
          login: 'alice',
          durationMs: 1500,
          bytesIn: 6,
          bytesOut: 26,
        },
        { type: 'connection', state: 'close' },
        { type: 'tunnel', state: 'ready', provider: 'pinggy' },
        { type: 'key', keyType: 'ssh-ed25519', fingerprint: 'SHA256:abc', source: 'agent' },
      ] satisfies TunnelEvent[]
    ).map(describeEvent);
    expect(lines).toEqual([
      'Accepted alice with the key SHA256:abc.',
      'Accepted a client.',
      'Refused mallory, because of login-not-allowed.',
      'Refused a client, because of refused.',
      'Opened a connection to db for alice.',
      'Opened a connection.',
      'Closed a connection to db for alice after 1.5 second(s), with 6 byte(s) in and 26 byte(s) out.',
      'Closed a connection, with 0 byte(s) in and 0 byte(s) out.',
      'The pinggy tunnel is ready.',
      undefined,
    ]);
  });

  it('ignore a missing handler', () => {
    expect(() => emitter(undefined)({ type: 'tunnel', state: 'ready', provider: 'x' })).not.toThrow();
  });
});

describe('what the events hold', () => {
  it('has no signature, challenge, certificate or key material in any event', () => {
    expect(everything.length).toBeGreaterThan(0);
    const text = JSON.stringify(everything);
    // What clients sent holds each challenge and each signature, and the keys and certificate are files and text.
    expect(sent.length).toBeGreaterThan(0);
    for (const secret of sent) expect(text).not.toContain(secret);
    for (const name of ['ed', 'rsa', 'small', 'ecdsa', 'mallory']) {
      const body = readFileSync(join(dir, name), 'utf8')
        .split('\n')
        .filter((line) => line !== '' && !line.startsWith('-----'));
      for (const line of body) expect(text).not.toContain(line);
    }
    expect(text).not.toContain('BEGIN');
    expect(text).not.toContain('PRIVATE');
    expect(text).not.toContain('ssh:');
  });
});
