import { message } from './client.js';
const runOf = (json) => ({
    id: json.id,
    attempt: json.run_attempt,
    branch: json.head_branch ?? '',
    url: json.html_url,
});
export class Github {
    options;
    apiUrl;
    get;
    constructor(options) {
        this.options = options;
        this.apiUrl = (options.apiUrl ?? 'https://api.github.com').replace(/\/+$/, '');
        this.get = options.fetch ?? fetch;
    }
    async request(url, authorized, accept) {
        const headers = {
            Accept: accept,
            'User-Agent': 'actions-tunnel',
            'X-GitHub-Api-Version': '2022-11-28',
        };
        if (authorized)
            headers.Authorization = `Bearer ${this.options.token}`;
        try {
            return await this.get(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(30_000) });
        }
        catch (error) {
            throw new Error(`Could not reach GitHub at ${new URL(url).origin}: ${message(error)}.`, { cause: error });
        }
    }
    // Fails with a sentence that says what GitHub did, for what the caller asked for.
    async check(response, what) {
        if (response.status >= 200 && response.status < 300)
            return response;
        if (response.status === 401)
            throw new Error('GitHub did not accept the token; check GH_TOKEN or GITHUB_TOKEN, or run gh auth login.');
        if (response.status === 403)
            throw new Error(`GitHub refused the token for ${what}; it needs read access to the repository's Actions.`);
        if (response.status === 404)
            throw new Error(`GitHub has no ${what}, or the token cannot see it.`);
        if (response.status === 410)
            throw new Error(`GitHub no longer has ${what}, since it expired.`);
        throw new Error(`GitHub answered ${response.status} for ${what}.`);
    }
    async json(path, what) {
        const response = await this.check(await this.request(`${this.apiUrl}${path}`, true, 'application/vnd.github+json'), what);
        return (await response.json());
    }
    // The login that the token belongs to.
    async login() {
        const { login } = await this.json('/user', 'user for the token');
        return login;
    }
    async run(repo, id) {
        return runOf(await this.json(`/repos/${repo}/actions/runs/${id}`, `run ${id} of ${repo}`));
    }
    // The runs that are in progress, the latest first, of a branch when there is one.
    async runsInProgress(repo, branch) {
        const query = `status=in_progress&per_page=30${branch === undefined ? '' : `&branch=${encodeURIComponent(branch)}`}`;
        const { workflow_runs } = await this.json(`/repos/${repo}/actions/runs?${query}`, `runs of ${repo}`);
        return workflow_runs.map(runOf).sort((first, second) => second.id - first.id);
    }
    // The id of the artifact of a run that has this name, or nothing.
    async artifactId(repo, run, name) {
        const { artifacts } = await this.json(`/repos/${repo}/actions/runs/${run}/artifacts?name=${encodeURIComponent(name)}`, `artifacts of run ${run} of ${repo}`);
        return artifacts.find((artifact) => artifact.name === name && !artifact.expired)?.id;
    }
    // Downloads an artifact, as a zip. GitHub answers with a redirect to where it keeps the bytes, which is another server
    // that must not get the token, so the redirect is followed without it.
    async download(repo, artifact) {
        let response = await this.request(`${this.apiUrl}/repos/${repo}/actions/artifacts/${artifact}/zip`, true, 'application/vnd.github+json');
        const location = response.headers.get('location');
        if (response.status >= 300 && response.status < 400 && location !== null) {
            response = await this.request(new URL(location, this.apiUrl).href, false, 'application/zip');
        }
        return Buffer.from(await (await this.check(response, `artifact ${artifact} of ${repo}`)).arrayBuffer());
    }
}
