import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { makeZip } from './zip.js';

export interface FakeRun {
  id: number;
  attempt?: number;
  branch?: string;
  status?: string;
}

interface FakeArtifact {
  id: number;
  name: string;
  expired: boolean;
  zip: Buffer;
}

export interface Request {
  server: 'api' | 'blob';
  path: string;
  authorization: string | undefined;
}

export interface FakeGithub {
  // Where the API is, as GITHUB_API_URL names it.
  url: string;
  // Every request that either server got, with the Authorization header that came with it.
  requests: Request[];
  // The login that the token belongs to.
  login: string;
  addRun(run: FakeRun): void;
  // Puts an artifact in a run, as a zip with one file.
  addArtifact(run: number, name: string, content: string, options?: { expired?: boolean }): void;
  // Makes the next request for this path answer with this status.
  fail(path: string, status: number): void;
  close(): Promise<void>;
}

// Stands in for GitHub's API and for the server that holds the bytes of artifacts, which the API redirects to, on two
// ports. It knows one repository, o/r, and one token.
export async function startFakeGithub(token = 'secret-token', repo = 'o/r'): Promise<FakeGithub> {
  const runs = new Map<number, Required<FakeRun>>();
  const artifacts = new Map<number, FakeArtifact[]>();
  const failures = new Map<string, number>();
  const requests: Request[] = [];
  let next = 100;

  const send = (response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    response.end(typeof body === 'string' || body instanceof Buffer ? body : JSON.stringify(body));
  };

  const blob: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    requests.push({ server: 'blob', path: request.url!, authorization: request.headers.authorization });
    const id = Number(request.url!.slice(1));
    const found = [...artifacts.values()].flat().find((artifact) => artifact.id === id);
    if (found === undefined) send(response, 404, {});
    else send(response, 200, found.zip, { 'Content-Type': 'application/zip' });
  });
  blob.listen(0, '127.0.0.1');
  await once(blob, 'listening');
  const blobUrl = `http://127.0.0.1:${(blob.address() as AddressInfo).port}`;

  const api: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const { pathname, searchParams } = new URL(request.url!, 'http://127.0.0.1');
    requests.push({ server: 'api', path: request.url!, authorization: request.headers.authorization });
    const failure = failures.get(pathname);
    if (failure !== undefined) {
      failures.delete(pathname);
      return send(response, failure, { message: 'failed' });
    }
    if (request.headers.authorization !== `Bearer ${token}`) return send(response, 401, { message: 'Bad credentials' });
    if (pathname === '/user') return send(response, 200, { login: fake.login });
    const prefix = `/repos/${repo}/actions/`;
    if (!pathname.startsWith(prefix)) return send(response, 404, { message: 'Not Found' });
    const rest = pathname.slice(prefix.length).split('/');
    const json = (run: Required<FakeRun>) => ({
      id: run.id,
      run_attempt: run.attempt,
      head_branch: run.branch,
      status: run.status,
      html_url: `https://github.com/${repo}/actions/runs/${run.id}`,
    });
    if (rest[0] === 'runs' && rest.length === 1) {
      const branch = searchParams.get('branch');
      const listed = [...runs.values()].filter(
        (run) => run.status === searchParams.get('status') && (branch === null || run.branch === branch),
      );
      return send(response, 200, { workflow_runs: listed.map(json) });
    }
    const run = runs.get(Number(rest[1]));
    if (rest[0] === 'runs' && rest.length === 2) {
      return run === undefined ? send(response, 404, {}) : send(response, 200, json(run));
    }
    if (rest[0] === 'runs' && rest[2] === 'artifacts') {
      const name = searchParams.get('name');
      const listed = (artifacts.get(Number(rest[1])) ?? []).filter(
        (artifact) => name === null || artifact.name === name,
      );
      return send(response, 200, { artifacts: listed.map(({ id, name, expired }) => ({ id, name, expired })) });
    }
    if (rest[0] === 'artifacts' && rest[2] === 'zip') {
      return send(response, 302, '', { Location: `${blobUrl}/${rest[1]}` });
    }
    return send(response, 404, { message: 'Not Found' });
  });
  api.listen(0, '127.0.0.1');
  await once(api, 'listening');

  const fake: FakeGithub = {
    url: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
    requests,
    login: 'alice',
    addRun: (run) => runs.set(run.id, { attempt: 1, branch: 'main', status: 'in_progress', ...run }),
    addArtifact: (run, name, content, options = {}) => {
      const list = artifacts.get(run) ?? [];
      list.push({ id: next++, name, expired: options.expired ?? false, zip: makeZip({ 'endpoint.json': content }) });
      artifacts.set(run, list);
    },
    fail: (path, status) => void failures.set(path, status),
    close: () =>
      Promise.all(
        [api, blob].map(
          (server) => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve()))),
        ),
      ).then(() => undefined),
  };
  return fake;
}
