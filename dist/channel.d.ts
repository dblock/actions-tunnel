import type { ArtifactClient } from '@actions/artifact';
import { type Endpoint } from './client.js';
import type { TunnelSpec } from './tunnels/index.js';
import { type Auth, type ChannelEndpoint } from './endpoint.js';
import { type Answer } from './gate.js';
import { type KeyCache } from './key.js';
import type { AuthInput } from './inputs.js';
import { type KeyFetcher } from './ssh.js';
export declare const actionsKeyCache: KeyCache;
export interface HostOptions {
    id: string;
    auth: AuthInput;
    encrypt: boolean;
    tunnel: TunnelSpec;
    services: Record<string, number>;
    keyCache: KeyCache;
    cacheAvailable: boolean;
    log: (line: string) => void;
    warn: (line: string) => void;
    hide: (secret: string) => void;
    time?: <T>(phase: string, work: Promise<T>) => Promise<T>;
    env?: NodeJS.ProcessEnv;
    workspace?: string;
    tunnelTimeoutMs?: number;
    scope?: string;
    artifacts?: ArtifactClient;
    allow?: string[];
    sshKeys?: KeyFetcher;
    onConnection?: (event: 'open' | 'close') => void;
}
export interface HostedChannel {
    auth: Auth;
    encrypted: boolean;
    opened: Promise<Endpoint>;
    reach(): Promise<Record<string, Endpoint>>;
    publish(extra?: Record<string, string>): Promise<void>;
    close(): Promise<void>;
}
export declare function hostChannel(options: HostOptions): HostedChannel;
export interface JoinOptions {
    id: string;
    keyCache: KeyCache;
    log: (line: string) => void;
    hide: (secret: string) => void;
    workspace?: string;
    scope?: string;
    services?: string[];
}
export interface JoinedChannel {
    services: Record<string, Endpoint>;
    check(): Promise<void>;
    close(): void;
}
export declare function joinChannel(channel: ChannelEndpoint, options: JoinOptions): Promise<JoinedChannel>;
export interface OutsideOptions {
    log: (line: string) => void;
    scope?: string;
    ports?: Record<string, number>;
    answer: (service: string) => Answer;
}
export declare function joinOutside(channel: ChannelEndpoint, options: OutsideOptions): Promise<JoinedChannel>;
