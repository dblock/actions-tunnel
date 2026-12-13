import { type Certificate } from './certificate.js';
import type { Endpoint } from './client.js';
export interface VerifyContext {
    service: string;
    fingerprint?: string | undefined;
    authorized: boolean;
}
export type Verify = (answer: string, challenge: string, context: VerifyContext) => Promise<void>;
export type Answer = (challenge: string) => Promise<string>;
export interface GateOptions {
    timeoutMs?: number;
    log?: (line: string) => void;
    certificate?: Certificate;
    clients?: string;
    optionalClients?: boolean;
    onConnection?: (event: 'open' | 'close') => void;
    scope?: string;
}
export interface PassageOptions extends Omit<GateOptions, 'certificate' | 'clients' | 'optionalClients' | 'onConnection'> {
    port?: number;
    trust?: string;
    identity?: Certificate;
}
export interface Gate {
    port: number;
    close(): void;
}
export interface Passage extends Endpoint {
    check(): Promise<void>;
    close(): void;
}
export declare function openGate(targets: Record<string, Endpoint>, verify: Verify, options?: GateOptions): Promise<Gate>;
export declare function openPassage(remote: Endpoint, service: string, answer: Answer, options?: PassageOptions): Promise<Passage>;
