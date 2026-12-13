import { type Certificate } from './certificate.js';
import type { Answer, Verify } from './gate.js';
export interface KeyCache {
    restore(paths: string[], key: string): Promise<string | undefined>;
    save(paths: string[], key: string): Promise<number>;
}
export declare function keyPath(scope?: string): string;
export declare function keyName(id: string, run?: string, attempt?: string, scope?: string): string;
export declare function saveKey(id: string, cache: KeyCache, workspace?: string, scope?: string): Promise<Certificate>;
export interface RestoreOptions {
    workspace?: string;
    scope?: string;
    attempts?: number;
    delayMs?: number;
}
export declare function restoreKey(id: string, cache: KeyCache, options?: RestoreOptions): Promise<Certificate>;
export declare function secretLines(key: string): string[];
export declare const certificateAnswer: Answer;
export declare const certificateVerifier: Verify;
