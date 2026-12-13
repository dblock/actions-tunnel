import { checkServiceName, isServiceName } from './scope.js';
import { isLogin } from './ssh.js';

// The inputs of the host and work actions, parsed as pure functions so that a bad one fails with a clear sentence
// before anything starts.

function entries(value: string): string[] {
  return value
    .split(/[,\n]/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

// Reads the services of the host, as name=port pairs separated by commas or new lines.
export function parseServices(value: string): Record<string, number> {
  const invalid = (reason: string) =>
    new Error(`Input services must list name=port pairs, such as db=5432, cache=6379; ${reason}.`);
  const pairs = entries(value);
  if (pairs.length === 0) throw invalid('it is empty');
  const services: Record<string, number> = {};
  for (const pair of pairs) {
    const [name = '', port, ...rest] = pair.split('=').map((part) => part.trim());
    if (port === undefined || rest.length > 0) throw invalid(`"${pair}" is not a name=port pair`);
    if (!isServiceName(name)) {
      throw invalid(`"${name}" is not a service name, which is lower case letters and digits joined by hyphens`);
    }
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65_535) {
      throw invalid(`"${port}" is not a port from 1 to 65535`);
    }
    if (Object.hasOwn(services, name)) throw invalid(`"${name}" is listed twice`);
    services[name] = Number(port);
  }
  return services;
}

// Reads the GitHub logins that may connect from outside the run, in lower case, or none.
export function parseAllow(value: string): string[] {
  return [
    ...new Set(
      entries(value).map((login) => {
        if (!isLogin(login)) {
          throw new Error(
            `Input allow must list GitHub logins separated by commas or new lines, such as dblock, octocat; "${login}" is not a login.`,
          );
        }
        return login.toLowerCase();
      }),
    ),
  ];
}

// Reads the name that workers find the host by, which is validated like the name of a service.
export function parseName(value: string, fallback = 'tunnel'): string {
  const name = value.trim() === '' ? fallback : value.trim();
  if (!isServiceName(name)) {
    throw new Error(`Input name must be lower case letters and digits joined by hyphens, not "${value}".`);
  }
  return name;
}

// Reads the names of the services that a worker joins, or nothing for all of them.
export function parseServiceNames(value: string): string[] | undefined {
  const names = entries(value);
  if (names.length === 0) return undefined;
  return [...new Set(names.map(checkServiceName))];
}

function whole(input: string, value: string): number {
  const text = value.trim();
  if (!/^\d+$/.test(text) || Number(text) < 1 || !Number.isSafeInteger(Number(text))) {
    throw new Error(`Input ${input} must be a whole number of at least 1, not "${value}".`);
  }
  return Number(text);
}

// Reads how many workers the host waits for, or nothing when it does not wait.
export function parseWorkers(value: string): number | undefined {
  return value.trim() === '' ? undefined : whole('workers', value);
}

// Reads how many minutes the host holds its services open after its job's steps, from 0, which is not at all, to 60, and
// not longer than the timeout that bounds its waiting.
export function parseHold(value: string, timeoutSeconds: number): number {
  const text = value.trim() === '' ? '0' : value.trim();
  if (!/^\d+$/.test(text) || Number(text) > 60) {
    throw new Error(`Input hold must be a whole number of minutes from 0 to 60, not "${value}".`);
  }
  if (Number(text) * 60 > timeoutSeconds) {
    throw new Error(
      `Input hold must not be longer than timeout, which is ${timeoutSeconds} second(s), and ${text} minute(s) are longer.`,
    );
  }
  return Number(text);
}

// Reads a number of seconds, which is the fallback when the input is empty.
export function parseSeconds(input: string, value: string, fallback: number): number {
  return value.trim() === '' ? fallback : whole(input, value);
}
