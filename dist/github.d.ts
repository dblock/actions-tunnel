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
export declare class Github {
    private readonly options;
    private readonly apiUrl;
    private readonly get;
    constructor(options: GithubOptions);
    private request;
    private check;
    private json;
    login(): Promise<string>;
    run(repo: string, id: number): Promise<Run>;
    runsInProgress(repo: string, branch?: string): Promise<Run[]>;
    artifactId(repo: string, run: number, name: string): Promise<number | undefined>;
    download(repo: string, artifact: number): Promise<Buffer>;
}
