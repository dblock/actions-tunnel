import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KeyFetcher } from '../../src/ssh.js';
import { parseKeys } from '../../src/ssh.js';

// Whether OpenSSH is installed, which the tests of real signatures need. They are skipped where it is not, and say so in
// their names.
export const hasOpenSsh = ['ssh-keygen', 'ssh-add', 'ssh-agent'].every(
  (program) => spawnSync(program, ['-V'], { stdio: 'ignore' }).error === undefined,
);

export const SKIPPED = 'skipped when OpenSSH is not installed';

export interface TestKey {
  // The private key file and the public key file next to it.
  file: string;
  publicFile: string;
  // The public key line, as GitHub lists it.
  line: string;
}

// Makes a key pair with ssh-keygen in an owned temporary directory that the caller removes with the others.
export function makeKey(
  dir: string,
  name: string,
  type = 'ed25519',
  comment = `${name}@example.com`,
  bits = 2048,
): TestKey {
  const file = join(dir, name);
  execFileSync('ssh-keygen', [
    '-q',
    '-t',
    type,
    ...(type === 'rsa' ? ['-b', String(bits)] : []),
    '-N',
    '',
    '-C',
    comment,
    '-f',
    file,
  ]);
  return { file, publicFile: `${file}.pub`, line: readFileSync(`${file}.pub`, 'utf8').trim() };
}

export const temporaryDirectory = (): string => mkdtempSync(join(tmpdir(), 'actions-tunnel-ssh-test-'));

// Stands in for GitHub's list of keys: a login has the keys that it is given, and the fetcher counts its calls.
export function keysOf(people: Record<string, TestKey[]>): KeyFetcher & { calls: string[] } {
  const calls: string[] = [];
  const fetcher: KeyFetcher = async (login) => {
    calls.push(login);
    const keys = people[login];
    if (keys === undefined) throw new Error(`GitHub answered 404 when asked for the keys of ${login}.`);
    return parseKeys(keys.map((key) => key.line).join('\n'));
  };
  return Object.assign(fetcher, { calls });
}

// An ssh-agent of its own, with the keys that it is given, whose socket is in the environment that it returns.
export async function startAgent(
  dir: string,
  keys: TestKey[],
): Promise<{ env: NodeJS.ProcessEnv; stop(): void; process: ChildProcess }> {
  const socket = join(dir, 'agent.sock');
  const agent = spawn('ssh-agent', ['-D', '-a', socket], { stdio: 'ignore' });
  for (let waited = 0; !existsSync(socket); waited += 20) {
    if (waited > 5_000) throw new Error('ssh-agent did not start.');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const env = { ...process.env, SSH_AUTH_SOCK: socket };
  for (const key of keys) execFileSync('ssh-add', ['-q', key.file], { env });
  return { env, stop: () => agent.kill(), process: agent };
}
