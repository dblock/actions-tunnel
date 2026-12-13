import type { Auth } from './endpoint.js';
export type AuthInput = Auth | 'auto';
export declare function parseAuth(value: string): AuthInput;
export declare function parseEncrypt(value: string): boolean;
