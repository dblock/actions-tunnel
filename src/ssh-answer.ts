import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { certificateFingerprint } from './certificate.js';
import { message } from './client.js';
import type { Answer } from './gate.js';
import { checkLogin, NAMESPACE, signedMessage } from './ssh.js';

// The client side of an ssh answer: it signs the message of a challenge with `ssh-keygen -Y sign`, which can use a key
// that ssh-agent holds, such as one on a hardware token, so the private key never reaches this code. The answer is
// `ssh:<login>:<base64 of the binary SSHSIG signature>`, one token without spaces, which the gate checks.

const run = promisify(execFile);

export interface SshAnswerOptions {
  // The GitHub login that the key belongs to.
  login: string;
  // The service that the answer is for, which the signature names.
  service: string;
  // The gate's certificate, in PEM, which the signature names too.
  cert: string;
  // A public key file, or a private key file, to sign with. Without it, the key comes from ssh-agent.
  file?: string;
  // Which of the keys that ssh-agent holds to use: the first ssh-ed25519 key whose line has this text, such as a part of
  // its comment. Without it, the first ssh-ed25519 key.
  match?: string;
  // The environment of ssh-keygen and ssh-add, such as SSH_AUTH_SOCK. It is the process's own unless given.
  env?: NodeJS.ProcessEnv;
  // The programs to run, which are looked up on the path unless given.
  keygen?: string;
  add?: string;
}

// Runs a program with an argument list and no shell, and says in a sentence why it failed.
async function tool(program: string, args: string[], env: NodeJS.ProcessEnv | undefined): Promise<string> {
  try {
    return (await run(program, args, { ...(env ? { env } : {}), maxBuffer: 1024 * 1024 })).stdout;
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

// Says that a public key line is of a type that this version cannot sign for.
function checkType(line: string): void {
  const type = /^((?:ssh|ecdsa|sk)-\S+) [A-Za-z0-9+/=]+/.exec(line.trim())?.[1];
  if (type === undefined || type === 'ssh-ed25519') return;
  throw new Error(
    type.startsWith('sk-')
      ? `The key type ${type} is not supported, since the gate cannot check its signatures; use an ssh-ed25519 key.`
      : `The key type ${type} is not supported; use an ssh-ed25519 key.`,
  );
}

// The first ssh-ed25519 key that ssh-agent holds, with the text, as a public key line.
async function agentKey(options: SshAnswerOptions): Promise<string> {
  const { match, env, add = 'ssh-add' } = options;
  const lines = (await tool(add, ['-L'], env)).split('\n').filter((line) => line.startsWith('ssh-ed25519 '));
  const found = lines.find((line) => match === undefined || line.includes(match));
  if (found === undefined) {
    throw new Error(
      match === undefined
        ? 'ssh-agent holds no ssh-ed25519 key; add one with ssh-add, or name a key file.'
        : `ssh-agent holds no ssh-ed25519 key with "${match}" in its line; check ssh-add -L, or name a key file.`,
    );
  }
  return found;
}

// Signs a message with ssh-keygen in the namespace of this project, and returns the binary signature in base64.
async function sign(options: SshAnswerOptions, text: string): Promise<string> {
  const { file, env, keygen = 'ssh-keygen' } = options;
  const dir = await mkdtemp(join(tmpdir(), 'actions-tunnel-ssh-'));
  try {
    let key = file;
    if (key === undefined) {
      key = join(dir, 'agent.pub');
      await writeFile(key, `${await agentKey(options)}\n`);
    } else {
      checkType(await readFile(key, 'utf8').catch(() => ''));
    }
    const target = join(dir, 'message');
    await writeFile(target, text);
    await tool(keygen, ['-Y', 'sign', '-n', NAMESPACE, '-f', key, target], env);
    const armored = await readFile(`${target}.sig`, 'utf8');
    return armored
      .split('\n')
      .filter((line) => line !== '' && !line.startsWith('-----'))
      .join('');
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
