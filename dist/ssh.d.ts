import type { Verify } from './gate.js';
export declare const NAMESPACE = "actions-tunnel";
export declare const REFUSED = "The ssh answer is not accepted.";
export declare function isLogin(value: unknown): value is string;
export declare function checkLogin(login: string): string;
export declare function signedMessage(challenge: string, service: string, fingerprint: string): string;
export declare function verifySignature(blob: Buffer, text: string): Buffer;
export declare function parseKeys(text: string): Buffer[];
export type KeyFetcher = (login: string) => Promise<Buffer[]>;
export interface GithubKeysOptions {
    timeoutMs?: number;
    fetch?: typeof fetch;
    url?: string;
}
export declare function githubKeys(options?: GithubKeysOptions): KeyFetcher;
export declare function cachedKeys(fetcher: KeyFetcher, ttlMs?: number, now?: () => number): KeyFetcher;
export interface SshVerifierOptions {
    allow: string[];
    keys: KeyFetcher;
    log: (line: string) => void;
}
export declare function sshVerifier({ allow, keys, log }: SshVerifierOptions): Verify;
export declare function withSsh(base: Verify, ssh: Verify): Verify;
