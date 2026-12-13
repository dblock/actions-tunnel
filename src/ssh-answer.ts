import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { certificateFingerprint } from './certificate.js';
import { message } from './client.js';
import type { Answer } from './gate.js';
import { checkLogin, keyFingerprint, NAMESPACE, parsePublicKey, signedMessage, verifySignature } from './ssh.js';

// The client side of an ssh answer: it signs the message of a challenge with `ssh-keygen -Y sign`, which can use a key
// that ssh-agent holds, such as one on a hardware token, so the private key never reaches this code. The answer is
// `ssh:<login>:<base64 of the binary SSHSIG signature>`, one token without spaces, which the gate checks.

const run = promisify(execFile);

// The key that signs, as far as its public part says. Nothing of the private key is in it.
export interface SigningKey {
  type: 'ssh-ed25519' | 'ssh-rsa';
  // The SHA256: fingerprint, as ssh-keygen -l prints it.
  fingerprint: string;
  // The comment of the public key, when it is known. A private key file has one only when a .pub file is next to it.
  comment?: string;
  // Whether ssh-agent holds the key, or a key file was given.
  source: 'agent' | 'key-file';
}

export interface SshAnswerOptions {
  // The GitHub login that the key belongs to.
  login: string;
  // The service that the answer is for, which the signature names.
  service: string;
  // The gate's certificate, in PEM, which the signature names too.
  cert: string;
  // A public key file, or a private key file, to sign with. When no such file exists, or the value starts with SHA256:,
  // it names a key of ssh-agent instead: the first supported key whose ssh-add -L line has this text, such as a part of
  // its comment, or whose fingerprint is this value. Without it, the first supported key of ssh-agent.
  key?: string;
  // The environment of ssh-keygen, ssh-add and ssh, such as SSH_AUTH_SOCK. It is the process's own unless given.
  env?: NodeJS.ProcessEnv;
  // The programs to run, which are looked up on the path unless given. ssh only reads the configuration, to find the
  // agent that IdentityAgent names.
  keygen?: string;
  add?: string;
  ssh?: string;
  // Called with the key after it has signed, for each answer, so a caller that prints it should print each fingerprint
  // once. It gets the public fingerprint and comment only.
  onKey?: (key: SigningKey) => void;
}

// Runs a program with an argument list and no shell, and says in a sentence why it failed.
async function tool(
  program: string,
  args: string[],
  env: NodeJS.ProcessEnv | undefined,
  timeout?: number,
): Promise<string> {
  try {
    return (
      await run(program, args, {
        ...(env ? { env } : {}),
        ...(timeout === undefined ? {} : { timeout }),
        maxBuffer: 1024 * 1024,
      })
    ).stdout;
  } catch (error) {
    const { code, stderr, stdout } = error as { code?: unknown; stderr?: unknown; stdout?: unknown };
    if (code === 'ENOENT')
      throw new Error(`Could not run ${program}, which is part of OpenSSH; install it.`, { cause: error });
    // ssh-add says on its standard output that an agent has no keys.
    const said = [stderr, stdout].find((text) => typeof text === 'string' && text.trim() !== '') as string | undefined;
    const detail = said === undefined ? message(error) : said.trim();
    throw new Error(`${program} failed: ${detail.replace(/[.\s]+$/, '')}.`, { cause: error });
  }
}

// Says that a public key file is of a type that the gate cannot check. A private key file is checked after it signs.
function checkType(line: string): void {
  const data = /^(?:ssh|ecdsa|sk)-\S+ ([A-Za-z0-9+/=]+)/.exec(line.trim())?.[1];
  if (data !== undefined) parsePublicKey(Buffer.from(data, 'base64'));
}

interface AgentLine {
  line: string;
  fingerprint: string;
  comment: string;
}

// The supported keys in the output of ssh-add -L: ssh-ed25519 keys, and ssh-rsa keys of at least 2048 bits.
function supportedKeys(output: string): AgentLine[] {
  const keys: AgentLine[] = [];
  for (const line of output.split('\n')) {
    const [type, data, ...comment] = line.trim().split(/\s+/);
    if (type === undefined || data === undefined || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) continue;
    const blob = Buffer.from(data, 'base64');
    try {
      if (parsePublicKey(blob).type !== type) continue;
    } catch {
      continue;
    }
    keys.push({ line: line.trim(), fingerprint: keyFingerprint(blob), comment: comment.join(' ') });
  }
  return keys;
}

// The first supported key that an agent holds and that the choice names, as a public key line, or the error that says
// why there is none.
async function search(options: SshAnswerOptions, env: NodeJS.ProcessEnv | undefined): Promise<string | Error> {
  const { key: agentKey, add = 'ssh-add' } = options;
  try {
    const keys = supportedKeys(await tool(add, ['-L'], env));
    if (keys.length === 0) {
      return new Error(
        'ssh-agent holds no ssh-ed25519 key or ssh-rsa key of 2048 bits or more; add one with ssh-add, or name a key file.',
      );
    }
    const found = keys.find(
      (key) =>
        agentKey === undefined ||
        key.fingerprint === agentKey ||
        key.fingerprint === `SHA256:${agentKey}` ||
        key.line.includes(agentKey),
    );
    if (found !== undefined) return found.line;
    const held = keys.map((key) => (key.comment === '' ? key.fingerprint : `${key.fingerprint} (${key.comment})`));
    return new Error(
      `"${agentKey}" is not a key file, and no key of ssh-agent matches it; ssh-agent holds these supported keys: ${held.join(', ')}.`,
    );
  } catch (error) {
    return error as Error;
  }
}

// The socket of the agent that the ssh configuration names with IdentityAgent, if it names one that exists. ssh and git
// use it, but ssh-add and ssh-keygen read only SSH_AUTH_SOCK. The keys here are GitHub keys, so ask for the
// configuration of github.com. ssh -G only prints the configuration, and never connects or asks anything.
async function configuredAgent(options: SshAnswerOptions): Promise<string | undefined> {
  const { env, ssh = 'ssh' } = options;
  try {
    const output = await tool(ssh, ['-G', '-o', 'BatchMode=yes', 'github.com'], env, 5_000);
    const value = /^identityagent (.+)$/m.exec(output)?.[1]?.trim();
    if (value === undefined || !isAbsolute(value) || !(await stat(value)).isSocket()) return undefined;
    return value;
  } catch {
    return undefined;
  }
}

// The first supported key that ssh-agent holds, with the environment of the agent that holds it. The agent of
// SSH_AUTH_SOCK comes first. When it has no such key, the agent that the ssh configuration names is tried, and when that
// has none either, the error is the first one.
async function agentKey(options: SshAnswerOptions): Promise<{ line: string; env: NodeJS.ProcessEnv | undefined }> {
  const { env } = options;
  const first = await search(options, env);
  if (typeof first === 'string') return { line: first, env };
  const socket = await configuredAgent(options);
  if (socket !== undefined) {
    const configured = { ...(env ?? process.env), SSH_AUTH_SOCK: socket };
    const second = await search(options, configured);
    if (typeof second === 'string') return { line: second, env: configured };
  }
  throw first;
}

// Whether the value of the key option names an existing file, which is then the key. A value that starts with SHA256: is
// a fingerprint, and is never read as a file.
async function isFile(value: string | undefined): Promise<boolean> {
  if (value === undefined || value.startsWith('SHA256:')) return false;
  return (await stat(value).catch(() => undefined))?.isFile() === true;
}

// The comment of a public key line, or of the .pub file next to a private key file when it holds the same key.
async function commentOf(file: string, blob: Buffer): Promise<string | undefined> {
  for (const path of [file, `${file}.pub`]) {
    const [type, data, ...words] = (await readFile(path, 'utf8').catch(() => '')).trim().split(/\s+/);
    if (type !== undefined && data !== undefined && Buffer.from(data, 'base64').equals(blob)) {
      return words.length === 0 ? undefined : words.join(' ');
    }
  }
  return undefined;
}

// Signs a message with ssh-keygen in the namespace of this project, and returns the binary signature in base64.
async function sign(options: SshAnswerOptions, text: string): Promise<string> {
  const { keygen = 'ssh-keygen' } = options;
  const dir = await mkdtemp(join(tmpdir(), 'actions-tunnel-ssh-'));
  try {
    let key = (await isFile(options.key)) ? options.key : undefined;
    const fromAgent = key === undefined;
    let env = options.env;
    if (key === undefined) {
      key = join(dir, 'agent.pub');
      const found = await agentKey(options);
      env = found.env;
      await writeFile(key, `${found.line}\n`);
    } else {
      checkType(await readFile(key, 'utf8').catch(() => ''));
    }
    const target = join(dir, 'message');
    await writeFile(target, text);
    // The hash is SHA-512, and an RSA key then signs with rsa-sha2-512, never with SHA-1.
    await tool(keygen, ['-Y', 'sign', '-Ohashalg=sha512', '-n', NAMESPACE, '-f', key, target], env);
    const armored = await readFile(`${target}.sig`, 'utf8');
    const signature = armored
      .split('\n')
      .filter((line) => line !== '' && !line.startsWith('-----'))
      .join('');
    // Check the signature as the gate will, so that a key that it would refuse fails here with the reason.
    let blob: Buffer;
    try {
      blob = verifySignature(Buffer.from(signature, 'base64'), text);
    } catch (error) {
      throw new Error(`The gate would not accept this key: ${message(error)}`, { cause: error });
    }
    if (options.onKey) {
      const comment = await commentOf(key, blob);
      options.onKey({
        type: parsePublicKey(blob).type,
        fingerprint: keyFingerprint(blob),
        ...(comment === undefined ? {} : { comment }),
        source: fromAgent ? 'agent' : 'key-file',
      });
    }
    return signature;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Answers the challenges of a gate for a service by signing them with the key of a GitHub login. It signs for the
// service and the certificate that it is given, so the answer is of no use to another gate.
export function sshAnswer(options: SshAnswerOptions): Answer {
  const login = checkLogin(options.login);
  const fingerprint = certificateFingerprint(options.cert);
  return async (challenge) =>
    `ssh:${login}:${await sign(options, signedMessage(challenge, options.service, fingerprint))}`;
}
