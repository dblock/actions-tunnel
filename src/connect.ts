import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { message, type Endpoint } from './client.js';
import { joinOutside } from './channel.js';
import { artifactName, parseChannelEndpoint, type PublishedChannel } from './endpoint.js';
import { Github, type Run } from './github.js';
import { emitter, type EventHandler, type TunnelEvent } from './events.js';
import { sshAnswer } from './ssh-answer.js';
import { checkLogin, REFUSED } from './ssh.js';
import { isServiceName } from './scope.js';
import { readZipFile } from './zip.js';
import { FILE } from './artifacts.js';

// Makes this machine one more worker of a run that is in progress: it finds the run and the endpoint that its host
// published, proves that it is an allowed GitHub login by signing with an ssh key, and gives each service a local port.
// The GitHub token finds the run and downloads its artifact, and goes nowhere else: the tunnel only ever sees signatures.

const run = promisify(execFile);

export interface ConnectOptions {
  // The repository that runs the host, as owner/repo.
  repo: string;
  // The run to connect to, or the latest one in progress that has an endpoint.
  run?: number;
  // The name of the host, as in the name input of its host action.
  name?: string;
  // Only the runs of this branch.
  branch?: string;
  // The GitHub login to prove, or the one that the token belongs to.
  login?: string;
  // A key file to sign with. When no such file exists, the first supported key of ssh-agent whose ssh-add -L line has this
  // text, or whose fingerprint is this. Without it, the first supported key of ssh-agent.
  key?: string;
  // The local port of a service that is not to have any free one.
  ports?: Record<string, number>;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  // Finds the token of the gh program, which tests replace.
  gh?: (env: NodeJS.ProcessEnv) => Promise<string>;
  // Where the tools that sign are, and the environment that they run with.
  keygen?: string;
  add?: string;
  ssh?: string;
  log?: (line: string) => void;
  // Called with a key event once for each distinct key that signs, the first time it does, with its public fingerprint
  // and comment, and the login that it signs as.
  onEvent?: EventHandler;
  // How often to check that the tunnel is still there.
  keepaliveMs?: number;
}

export interface Connection {
  repo: string;
  run: Run;
  login: string;
  // The local address of each service.
  services: Record<string, Endpoint>;
  // When the tunnel closes, if it is known.
  expires?: Date;
  // Settles with why the tunnel is gone, once it is.
  closed: Promise<string>;
  close(): void;
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

// The token of GitHub's command line, which is how most people have one.
async function ghToken(env: NodeJS.ProcessEnv): Promise<string> {
  try {
    return (await run('gh', ['auth', 'token'], { env })).stdout.trim();
  } catch {
    return '';
  }
}

// The token to call GitHub's API with: the environment's, or the one that gh has.
export async function findToken(
  env: NodeJS.ProcessEnv,
  gh: (env: NodeJS.ProcessEnv) => Promise<string> = ghToken,
): Promise<string> {
  const token = env.GITHUB_TOKEN || env.GH_TOKEN || (await gh(env));
  if (!token) throw new Error('There is no GitHub token; set GH_TOKEN or GITHUB_TOKEN, or run gh auth login.');
  return token;
}

// The run to connect to and its endpoint: the one that is named, or the latest in progress that has an endpoint.
async function findEndpoint(
  github: Github,
  repo: string,
  name: string,
  wanted: number | undefined,
  branch: string | undefined,
): Promise<{ run: Run; published: PublishedChannel }> {
  const candidates =
    wanted === undefined ? await github.runsInProgress(repo, branch) : [await github.run(repo, wanted)];
  if (candidates.length === 0) {
    throw new Error(`No run of ${repo}${branch === undefined ? '' : ` on the branch ${branch}`} is in progress.`);
  }
  for (const candidate of candidates) {
    const artifact = artifactName(name, String(candidate.attempt));
    const id = await github.artifactId(repo, candidate.id, artifact);
    if (id === undefined) continue;
    const text = readZipFile(await github.download(repo, id), FILE).toString('utf8');
    return { run: candidate, published: parseChannelEndpoint(text) };
  }
  const names = candidates.map((candidate) => `${candidate.id}`).join(', ');
  throw new Error(
    `No endpoint was published by a host named ${name} in ${candidates.length === 1 ? `run ${names}` : `the runs ${names}`} of ${repo}; check that its host action runs, and its name input.`,
  );
}

export async function connect(options: ConnectOptions): Promise<Connection> {
  const { repo, name = 'tunnel', env = process.env, log = () => undefined, keepaliveMs = 15_000 } = options;
  if (!REPO.test(repo)) throw new Error(`The repository must be owner/repo, not "${repo}".`);
  if (!isServiceName(name)) {
    throw new Error(`The name of the host must be lower case letters and digits joined by hyphens, not "${name}".`);
  }
  const github = new Github({
    token: await findToken(env, options.gh),
    ...(env.GITHUB_API_URL ? { apiUrl: env.GITHUB_API_URL } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const login = checkLogin(options.login ?? (await github.login()));
  const { run: found, published } = await findEndpoint(github, repo, name, options.run, options.branch);
  log(`Found the endpoint of run ${found.id} of ${repo}.`);
  if (published.allow === undefined || published.allow.length === 0) {
    throw new Error(`The host of run ${found.id} allows no logins; set the allow input of its host action.`);
  }
  if (!published.allow.includes(login)) {
    throw new Error(`The host of run ${found.id} does not allow ${login}; it allows ${published.allow.join(', ')}.`);
  }
  const key = {
    ...(options.key === undefined ? {} : { key: options.key }),
    ...(options.keygen === undefined ? {} : { keygen: options.keygen }),
    ...(options.add === undefined ? {} : { add: options.add }),
    ...(options.ssh === undefined ? {} : { ssh: options.ssh }),
    env,
  };
  const reported = new Set<string>();
  const emit = emitter(options.onEvent);
  const onEvent = (event: TunnelEvent): void => {
    if (event.type === 'key') {
      if (reported.has(event.fingerprint)) return;
      reported.add(event.fingerprint);
    }
    emit(event);
  };
  let joined;
  try {
    joined = await joinOutside(published, {
      log,
      ...(options.ports ? { ports: options.ports } : {}),
      answer: (service) => sshAnswer({ login, service, cert: published.cert ?? '', ...key, onEvent }),
    });
  } catch (error) {
    const { code, port } = error as { code?: unknown; port?: unknown };
    if (code === 'EADDRINUSE') {
      throw new Error(`The local port ${String(port)} is in use; choose another with --service name=port.`, {
        cause: error,
      });
    }
    if (message(error).endsWith(REFUSED)) {
      throw new Error(
        `The host did not accept the ssh key of ${login}; the keys that GitHub lists for ${login} must include an ssh-ed25519 key, or an ssh-rsa key of 2048 bits or more, that signs.`,
        { cause: error },
      );
    }
    throw error;
  }
  const expires = published.extra.expires === undefined ? undefined : new Date(published.extra.expires);
  let stopped = false;
  const closed = (async () => {
    // A tunnel that fails twice in a row is gone, since one failure may be a service that is busy.
    for (let failures = 0; !stopped;) {
      // A timer that does not keep the process alive, so that a closed connection does not hold it up.
      await wait(keepaliveMs, undefined, { ref: false });
      if (stopped) break;
      failures = await joined.check().then(
        () => 0,
        () => failures + 1,
      );
      if (failures >= 2) return 'The tunnel closed, so the connection ended.';
    }
    return 'Disconnected.';
  })();
  return {
    repo,
    run: found,
    login,
    services: joined.services,
    ...(expires === undefined || Number.isNaN(expires.getTime()) ? {} : { expires }),
    closed,
    close: () => {
      stopped = true;
      joined.close();
    },
  };
}
