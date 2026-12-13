import type { Tunnel } from './process.js';
export type { Tunnel } from './process.js';
export interface TunnelKind {
    name: string;
    server: string;
    expiresMinutes?: number;
    open(localPort: number, server: string, timeoutMs: number): Promise<Tunnel>;
}
export declare const TUNNELS: Record<string, TunnelKind>;
export interface TunnelSpec {
    kind: TunnelKind;
    server: string;
}
export declare function parseTunnel(value: string): TunnelSpec;
