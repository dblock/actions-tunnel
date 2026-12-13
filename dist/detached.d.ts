export interface State {
    status: 'starting' | 'ready' | 'failed';
    pid?: number;
    ports?: Record<string, number>;
    endpoint?: string;
    error?: string;
}
export interface Files {
    state: string;
    log: string;
    stop: string;
    activity: string;
}
export interface Activity {
    total: number;
    open: number;
    lastClosed?: number;
}
export declare function filesOf(side: 'host' | 'join', name: string, directory?: string): Files;
export declare function writeState(file: string, state: State): Promise<void>;
export declare function readState(file: string): Promise<State | undefined>;
export declare function writeActivity(file: string, activity: Activity): Promise<void>;
export declare function readActivity(file: string): Promise<Activity | undefined>;
export declare function isAlive(pid: number): boolean;
export declare function spawnDetached(entry: string, env: NodeJS.ProcessEnv, logFile: string, args?: string[]): number;
export declare function waitForState(file: string, pid: number, timeoutMs: number, pollMs?: number): Promise<State>;
export declare function waitForStop(file: string, pollMs?: number): Promise<void>;
export declare function stopDetached(files: Files, pid: number, graceMs?: number, pollMs?: number): Promise<void>;
export declare function removeFiles(files: Files): Promise<void>;
