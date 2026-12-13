import type { ArtifactClient } from '@actions/artifact';
export declare const WORK_SETTINGS = "ACTIONS_TUNNEL_WORK_SETTINGS";
export interface WorkSettings {
    name: string;
    services: string[] | undefined;
    scope: string;
    timeoutSeconds: number;
}
export declare function readWorkInputs(): WorkSettings;
export declare function workMain(entry: string): Promise<void>;
export declare function workServe(env?: NodeJS.ProcessEnv): Promise<void>;
export declare function workPost(artifacts?: ArtifactClient): Promise<void>;
