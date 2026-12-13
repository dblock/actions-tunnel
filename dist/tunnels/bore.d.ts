import type { Endpoint } from '../client.js';
import { type Tunnel } from './process.js';
export declare const BORE_VERSION = "0.6.0";
export declare function boreUrl(version: string, platform: string, arch: string): string;
export declare function installBore(): Promise<string>;
export declare function parseBoreAddress(line: string): Endpoint | undefined;
export declare function openBore(localPort: number, server: string, timeoutMs: number): Promise<Tunnel>;
