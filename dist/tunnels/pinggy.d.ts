import type { Endpoint } from '../client.js';
import { type Tunnel } from './process.js';
export declare function parsePinggyAddress(line: string): Endpoint | undefined;
export declare function pinggyArgs(localPort: number, server: string, identity: string): string[];
export declare function createIdentity(): Promise<string>;
export declare function openPinggy(localPort: number, server: string, timeoutMs: number): Promise<Tunnel>;
