export declare function parseServices(value: string): Record<string, number>;
export declare function parseAllow(value: string): string[];
export declare function parseName(value: string, fallback?: string): string;
export declare function parseServiceNames(value: string): string[] | undefined;
export declare function parseWorkers(value: string): number | undefined;
export declare function parseHold(value: string, timeoutSeconds: number): number;
export declare function parseSeconds(input: string, value: string, fallback: number): number;
