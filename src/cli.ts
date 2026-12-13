import { parseArgs } from 'node:util';
import { message } from './client.js';
import { connect, type Connection } from './connect.js';
import type { KeyEvent } from './events.js';
import { isServiceName } from './scope.js';

// The command line of actions-tunnel, which makes a machine outside a run one more worker of it.

export const USAGE = `Usage: actions-tunnel connect <owner/repo> [options]

Connects this machine to the services that the host action of a run in progress shares, as a GitHub login that the host
allows with its allow input. It proves who you are by signing with an ssh key, and no secret leaves your machine.

Options:
  --run <id>              The run to connect to. The default is the latest run in progress that has an endpoint.
  --branch <name>         Only look at the runs of this branch.
  --name <name>           The name of the host, as in its name input. The default is tunnel.
  --login <login>         The GitHub login to prove. The default is the one that your token belongs to.
  --key <file-or-name>    A key file to sign with, or else the first key of ssh-agent whose ssh-add -L line has this text,
                          or whose fingerprint is this SHA256 value. The default is the first key of ssh-agent.
  --service <name>=<port> The local port of a service. The default is any free port. It can be given more than once.
  --help                  Prints this text.

The token comes from GH_TOKEN or GITHUB_TOKEN, or from gh auth token.
`;

export interface Io {
  env: NodeJS.ProcessEnv;
  fetch: typeof fetch;
  out: (line: string) => void;
  err: (line: string) => void;
  // Settles the wait when the person presses Ctrl-C, which is what a process signal does unless a test gives its own.
  interrupt: AbortSignal;
  now: () => number;
  keepaliveMs?: number;
}

// Reads the --service options into ports by name.
function parsePorts(values: string[]): Record<string, number> {
  const ports: Record<string, number> = {};
  for (const value of values) {
    const [name = '', port = '', ...rest] = value.split('=');
    if (rest.length > 0 || !isServiceName(name) || !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65_535) {
      throw new Error(`Option --service must be name=port, such as db=5432, not "${value}".`);
    }
    ports[name] = Number(port);
  }
  return ports;
}

// The line that says which key signs, with the public fingerprint and comment only, never a path.
export function describeKey(key: KeyEvent): string {
  const comment = key.comment === undefined ? '' : ` (${key.comment})`;
  const where = key.source === 'agent' ? 'from ssh-agent' : 'from the key file';
  const as = key.login === undefined ? '' : ` as ${key.login}`;
  return `Signing${as} with the ${key.keyType} key ${key.fingerprint}${comment} ${where}.`;
}

const arrow = (connection: Connection): string[] =>
  Object.entries(connection.services).map(([service, { host, port }]) => `${service} -> ${host}:${port}`);

function untilClosed(connection: Connection, interrupt: AbortSignal): Promise<string> {
  return new Promise((resolve) => {
    const done = () => resolve('Disconnected.');
    if (interrupt.aborted) done();
    else interrupt.addEventListener('abort', done, { once: true });
    void connection.closed.then(resolve);
  });
}

// Runs a command, and returns the exit code of the process.
export async function main(argv: string[], given: Partial<Io> = {}): Promise<number> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const own = given.interrupt === undefined;
  if (own) {
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }
  const io: Io = {
    env: process.env,
    fetch,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    interrupt: controller.signal,
    now: Date.now,
    ...given,
  };
  try {
    return await run(argv, io);
  } finally {
    if (own) {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  }
}

async function run(argv: string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        run: { type: 'string' },
        branch: { type: 'string' },
        name: { type: 'string' },
        login: { type: 'string' },
        key: { type: 'string' },
        service: { type: 'string', multiple: true },
        help: { type: 'boolean' },
      },
    });
  } catch (error) {
    io.err(`${message(error).replace(/\.$/, '')}. Run actions-tunnel --help for the options.`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help || positionals.length === 0) {
    io.out(USAGE);
    return values.help ? 0 : 2;
  }
  const [command, repo, ...extra] = positionals;
  if (command !== 'connect' || repo === undefined || extra.length > 0) {
    io.err('The command must be: actions-tunnel connect <owner/repo>. Run actions-tunnel --help for the options.');
    return 2;
  }
  let connection: Connection | undefined;
  try {
    const wanted = values.run === undefined ? undefined : Number(values.run);
    if (wanted !== undefined && (!/^\d+$/.test(values.run!) || !Number.isSafeInteger(wanted))) {
      throw new Error(`Option --run must be the number of a run, not "${values.run}".`);
    }
    connection = await connect({
      repo,
      env: io.env,
      fetch: io.fetch,
      ports: parsePorts(values.service ?? []),
      ...(wanted === undefined ? {} : { run: wanted }),
      ...(values.name === undefined ? {} : { name: values.name }),
      ...(values.branch === undefined ? {} : { branch: values.branch }),
      ...(values.login === undefined ? {} : { login: values.login }),
      ...(values.key === undefined ? {} : { key: values.key }),
      onEvent: (event) => {
        if (event.type === 'key') io.err(describeKey(event));
      },
      ...(io.keepaliveMs === undefined ? {} : { keepaliveMs: io.keepaliveMs }),
    });
    io.out(`Connected to run ${connection.run.id} of ${connection.repo} as ${connection.login}.`);
    arrow(connection).forEach(io.out);
    if (connection.expires !== undefined) {
      const minutes = Math.max(0, Math.round((connection.expires.getTime() - io.now()) / 60_000));
      io.out(`The tunnel closes in about ${minutes} minute(s), at ${connection.expires.toISOString()}.`);
    }
    io.out('Press Ctrl-C to disconnect.');
    const outcome = await untilClosed(connection, io.interrupt);
    io.out(outcome);
    return outcome === 'Disconnected.' ? 0 : 1;
  } catch (error) {
    io.err(message(error));
    return 1;
  } finally {
    connection?.close();
  }
}
