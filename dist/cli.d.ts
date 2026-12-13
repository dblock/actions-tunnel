export declare const USAGE = "Usage: actions-tunnel connect <owner/repo> [options]\n\nConnects this machine to the services that the host action of a run in progress shares, as a GitHub login that the host\nallows with its allow input. It proves who you are by signing with an ssh key, and no secret leaves your machine.\n\nOptions:\n  --run <id>              The run to connect to. The default is the latest run in progress that has an endpoint.\n  --branch <name>         Only look at the runs of this branch.\n  --name <name>           The name of the host, as in its name input. The default is tunnel.\n  --login <login>         The GitHub login to prove. The default is the one that your token belongs to.\n  --key <file-or-name>    A key file to sign with, or else the first key of ssh-agent whose ssh-add -L line has this text,\n                          or whose fingerprint is this SHA256 value. The default is the first key of ssh-agent.\n  --service <name>=<port> The local port of a service. The default is any free port. It can be given more than once.\n  --help                  Prints this text.\n\nThe token comes from GH_TOKEN or GITHUB_TOKEN, or from gh auth token.\n";
export interface Io {
    env: NodeJS.ProcessEnv;
    fetch: typeof fetch;
    out: (line: string) => void;
    err: (line: string) => void;
    interrupt: AbortSignal;
    now: () => number;
    keepaliveMs?: number;
}
export declare function main(argv: string[], given?: Partial<Io>): Promise<number>;
