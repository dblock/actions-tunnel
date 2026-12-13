import { type Endpoint } from './client.js';
import { type Run } from './github.js';
export interface ConnectOptions {
    repo: string;
    run?: number;
    name?: string;
    branch?: string;
    login?: string;
    key?: string;
    match?: string;
    ports?: Record<string, number>;
    env?: NodeJS.ProcessEnv;
    fetch?: typeof fetch;
    gh?: (env: NodeJS.ProcessEnv) => Promise<string>;
    keygen?: string;
    add?: string;
    log?: (line: string) => void;
    keepaliveMs?: number;
}
export interface Connection {
    repo: string;
    run: Run;
    login: string;
    services: Record<string, Endpoint>;
    expires?: Date;
    closed: Promise<string>;
    close(): void;
}
export declare function findToken(env: NodeJS.ProcessEnv, gh?: (env: NodeJS.ProcessEnv) => Promise<string>): Promise<string>;
export declare function connect(options: ConnectOptions): Promise<Connection>;
