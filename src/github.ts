import { message } from './client.js';

// The little of GitHub's REST API that a person outside a run needs to find the run that they want and the endpoint that
// its host published. The token is for GitHub's API alone: it goes only to the API's address, never to a redirect, and
// nothing here gives it to the tunnel.

export interface Run {
  id: number;
  attempt: number;
  branch: string;
  url: string;
}

export interface GithubOptions {
  token: string;
  apiUrl?: string;
  fetch?: typeof fetch;
}

interface RunJson {
  id: number;
  run_attempt: number;
  head_branch: string | null;
  html_url: string;
}

const runOf = (json: RunJson): Run => ({
  id: json.id,
  attempt: json.run_attempt,
  branch: json.head_branch ?? '',
  url: json.html_url,
});

export class Github {
  private readonly apiUrl: string;
  private readonly get: typeof fetch;

  constructor(private readonly options: GithubOptions) {
    this.apiUrl = (options.apiUrl ?? 'https://api.github.com').replace(/\/+$/, '');
    this.get = options.fetch ?? fetch;
  }

  private async request(url: string, authorized: boolean, accept: string): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: accept,
      'User-Agent': 'actions-tunnel',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (authorized) headers.Authorization = `Bearer ${this.options.token}`;
    try {
      return await this.get(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(30_000) });
    } catch (error) {
      throw new Error(`Could not reach GitHub at ${new URL(url).origin}: ${message(error)}.`, { cause: error });
    }
  }

  // Fails with a sentence that says what GitHub did, for what the caller asked for.
  private async check(response: Response, what: string): Promise<Response> {
    if (response.status >= 200 && response.status < 300) return response;
    if (response.status === 401)
      throw new Error('GitHub did not accept the token; check GH_TOKEN or GITHUB_TOKEN, or run gh auth login.');
    if (response.status === 403)
      throw new Error(`GitHub refused the token for ${what}; it needs read access to the repository's Actions.`);
    if (response.status === 404) throw new Error(`GitHub has no ${what}, or the token cannot see it.`);
    if (response.status === 410) throw new Error(`GitHub no longer has ${what}, since it expired.`);
    throw new Error(`GitHub answered ${response.status} for ${what}.`);
  }

  private async json<T>(path: string, what: string): Promise<T> {
    const response = await this.check(
      await this.request(`${this.apiUrl}${path}`, true, 'application/vnd.github+json'),
      what,
    );
    return (await response.json()) as T;
  }

  // The login that the token belongs to.
  async login(): Promise<string> {
    const { login } = await this.json<{ login: string }>('/user', 'user for the token');
    return login;
  }

  async run(repo: string, id: number): Promise<Run> {
    return runOf(await this.json<RunJson>(`/repos/${repo}/actions/runs/${id}`, `run ${id} of ${repo}`));
  }

  // The runs that are in progress, the latest first, of a branch when there is one.
  async runsInProgress(repo: string, branch?: string): Promise<Run[]> {
    const query = `status=in_progress&per_page=30${branch === undefined ? '' : `&branch=${encodeURIComponent(branch)}`}`;
    const { workflow_runs } = await this.json<{ workflow_runs: RunJson[] }>(
      `/repos/${repo}/actions/runs?${query}`,
      `runs of ${repo}`,
    );
    return workflow_runs.map(runOf).sort((first, second) => second.id - first.id);
  }

  // The id of the artifact of a run that has this name, or nothing.
  async artifactId(repo: string, run: number, name: string): Promise<number | undefined> {
    const { artifacts } = await this.json<{ artifacts: { id: number; name: string; expired: boolean }[] }>(
      `/repos/${repo}/actions/runs/${run}/artifacts?name=${encodeURIComponent(name)}`,
      `artifacts of run ${run} of ${repo}`,
    );
    return artifacts.find((artifact) => artifact.name === name && !artifact.expired)?.id;
  }

  // Downloads an artifact, as a zip. GitHub answers with a redirect to where it keeps the bytes, which is another server
  // that must not get the token, so the redirect is followed without it.
  async download(repo: string, artifact: number): Promise<Buffer> {
    let response = await this.request(
      `${this.apiUrl}/repos/${repo}/actions/artifacts/${artifact}/zip`,
      true,
      'application/vnd.github+json',
    );
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location !== null) {
      response = await this.request(new URL(location, this.apiUrl).href, false, 'application/zip');
    }
    return Buffer.from(await (await this.check(response, `artifact ${artifact} of ${repo}`)).arrayBuffer());
  }
}
