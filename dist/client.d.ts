export interface Endpoint {
    host: string;
    port: number;
}
export declare function sleep(ms: number): Promise<void>;
export declare function message(error: unknown): string;
