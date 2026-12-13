import type { ArtifactClient } from '@actions/artifact';
import { type JoinOptions } from './channel.js';
import { spawnDetached, type Files } from './detached.js';
export interface ServeJoinOptions extends Omit<JoinOptions, 'id'> {
    name: string;
    files: Files;
    discoverTimeoutMs?: number;
    intervalMs?: number | ((waitedMs: number) => number);
    artifacts?: ArtifactClient;
    pid?: number;
}
export declare function serveJoin(options: ServeJoinOptions): Promise<void>;
export interface StartJoinOptions {
    entry: string;
    env: NodeJS.ProcessEnv;
    files: Files;
    startTimeoutMs?: number;
    spawn?: typeof spawnDetached;
}
export declare function startJoin(options: StartJoinOptions): Promise<{
    pid: number;
    ports: Record<string, number>;
}>;
export interface FinishJoinOptions {
    name: string;
    files: Files;
    pid: number;
    artifacts?: ArtifactClient;
    graceMs?: number;
}
export declare function finishJoin(options: FinishJoinOptions): Promise<void>;
