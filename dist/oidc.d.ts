import { type JWTVerifyGetKey } from 'jose';
import type { Auth } from './endpoint.js';
import type { Verify } from './gate.js';
import type { AuthInput } from './inputs.js';
export declare function audience(challenge: string, scope?: string): string;
export declare function canRequestToken(env?: NodeJS.ProcessEnv): boolean;
export declare function fromFork(env?: NodeJS.ProcessEnv): boolean;
export declare function gated(auth: AuthInput, warn: (line: string) => void, env?: NodeJS.ProcessEnv, cache?: boolean): Auth;
export declare function requestToken(forAudience: string): Promise<string>;
export interface RunClaims {
    iss: string;
    repository_id: string;
    run_id: string;
    run_attempt: string;
}
export declare function runClaims(token: string): RunClaims;
export declare function verifier(own: RunClaims, keys?: JWTVerifyGetKey, scope?: string): Verify;
