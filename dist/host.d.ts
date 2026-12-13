import type { ArtifactClient } from '@actions/artifact';
import { type HostOptions } from './channel.js';
import { spawnDetached, type Activity, type Files, type State } from './detached.js';
export interface ServeHostOptions extends Omit<HostOptions, 'id' | 'time' | 'tunnelTimeoutMs'> {
    name: string;
    files: Files;
    serviceTimeoutMs?: number;
    pid?: number;
    activityMs?: number;
}
export declare function trackActivity(now?: () => number): {
    onConnection(event: "open" | "close"): void;
    take(): Activity | undefined;
};
export declare function waitForService(name: string, port: number, timeoutMs: number, intervalMs?: number): Promise<void>;
export declare function serveHost(options: ServeHostOptions): Promise<void>;
export interface StartHostOptions {
    entry: string;
    env: NodeJS.ProcessEnv;
    files: Files;
    startTimeoutMs?: number;
    spawn?: typeof spawnDetached;
}
export declare function startHost(options: StartHostOptions): Promise<{
    pid: number;
    state: State;
}>;
export interface FinishHostOptions {
    name: string;
    files: Files;
    pid: number;
    workers?: number;
    timeoutMs?: number;
    holdMs?: number;
    idleMs?: number;
    log: (line: string) => void;
    artifacts?: ArtifactClient;
    graceMs?: number;
    intervalMs?: number;
}
export declare function finishHost(options: FinishHostOptions): Promise<number | undefined>;
