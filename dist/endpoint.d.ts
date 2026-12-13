import { type ArtifactClient } from '@actions/artifact';
import { type Endpoint } from './client.js';
import type { Activity } from './detached.js';
export type Auth = 'oidc' | 'key' | 'none';
export interface ChannelEndpoint extends Endpoint {
    auth: Auth;
    services: string[];
    cert?: string;
    allow?: string[];
}
export interface PublishedChannel extends ChannelEndpoint {
    extra: Record<string, string>;
}
export declare const artifactName: (name: string, attempt?: string) => string;
export declare class HostFailedError extends Error {
}
export declare function parseChannelEndpoint(text: string): PublishedChannel;
export declare function publishChannelEndpoint(name: string, endpoint: Endpoint, auth: Auth, services: string[], cert: string | undefined, extra?: Record<string, string>, artifacts?: ArtifactClient, allow?: string[]): Promise<void>;
export declare function publishFailure(name: string, error: string, artifacts?: ArtifactClient): Promise<void>;
export declare function pollInterval(waitedMs: number): number;
export declare function discoverChannelEndpoint<T>(name: string, timeoutMs: number, intervalMs: number | ((waitedMs: number) => number), log: (line: string) => void, parse: (text: string) => T, client?: ArtifactClient): Promise<T>;
export declare function leftPrefix(name: string, attempt?: string): string;
export declare function publishLeft(name: string, artifacts?: ArtifactClient, id?: string): Promise<void>;
export declare function countLeft(name: string, artifacts?: ArtifactClient): Promise<number>;
export declare function releasePrefix(name: string, attempt?: string): string;
export declare function publishRelease(name: string, artifacts?: ArtifactClient, id?: string): Promise<void>;
export declare function isReleased(name: string, artifacts?: ArtifactClient): Promise<boolean>;
export interface HoldOptions {
    name: string;
    holdMs: number;
    log: (line: string) => void;
    artifacts?: ArtifactClient;
    intervalMs?: number;
    minuteMs?: number;
    activity?: () => Promise<Activity | undefined>;
    idleMs?: number;
}
export declare function holdOpen(options: HoldOptions): Promise<boolean>;
export declare function waitForLeft(name: string, expected: number, timeoutMs: number, log: (line: string) => void, artifacts?: ArtifactClient, intervalMs?: number): Promise<number>;
