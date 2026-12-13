import type { ArtifactClient } from '@actions/artifact';
import { type AuthInput } from '../inputs.js';
export declare const HOST_SETTINGS = "ACTIONS_TUNNEL_HOST_SETTINGS";
export interface HostSettings {
    name: string;
    services: Record<string, number>;
    auth: AuthInput;
    encrypt: boolean;
    tunnel: string;
    scope: string;
    allow: string[];
    startTimeoutSeconds: number;
}
export interface HostInputs extends HostSettings {
    workers: number | undefined;
    timeoutSeconds: number;
    holdMinutes: number;
}
export declare function readHostInputs(): HostInputs;
export declare function hostMain(entry: string): Promise<void>;
export declare function hostServe(env?: NodeJS.ProcessEnv): Promise<void>;
export declare function hostPost(artifacts?: ArtifactClient): Promise<void>;
