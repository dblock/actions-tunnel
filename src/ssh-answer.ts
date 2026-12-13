import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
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
  // The environment of ssh-keygen, ssh-add and ssh, such as SSH_AUTH_SOCK. It is the process's own unless given.
  env?: NodeJS.ProcessEnv;
  // The programs to run, which are looked up on the path unless given. ssh only reads the configuration, to find the
  // agent that IdentityAgent names.
  keygen?: string;
  add?: string;
  ssh?: string;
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

// The first ssh-ed25519 key that an agent holds, as a public key line, or the error that says why there is none.
async function search(options: SshAnswerOptions, env: NodeJS.ProcessEnv | undefined): Promise<string | Error> {
  const { match, add = 'ssh-add' } = options;
  try {
    const lines = (await tool(add, ['-L'], env)).split('\n').filter((line) => line.startsWith('ssh-ed25519 '));
    return (
      lines.find((line) => match === undefined || line.includes(match)) ??
      new Error(
        match === undefined
          ? 'ssh-agent holds no ssh-ed25519 key; add one with ssh-add, or name a key file.'
          : `ssh-agent holds no ssh-ed25519 key with "${match}" in its line; check ssh-add -L, or name a key file.`,
      )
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

// The first ssh-ed25519 key that ssh-agent holds, with the environment of the agent that holds it. The agent of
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

// Signs a message with ssh-keygen in the namespace of this project, and returns the binary signature in base64.
async function sign(options: SshAnswerOptions, text: string): Promise<string> {
  const { file, keygen = 'ssh-keygen' } = options;
  const dir = await mkdtemp(join(tmpdir(), 'actions-tunnel-ssh-'));
  try {
    let key = file;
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
