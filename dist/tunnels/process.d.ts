import type { Endpoint } from '../client.js';
export interface Tunnel extends Endpoint {
    stop(): void;
}
export declare function stripColors(line: string): string;
export declare function startTunnel(label: string, command: string, args: string[], parse: (line: string) => Endpoint | undefined, timeoutMs: number): Promise<Tunnel>;
