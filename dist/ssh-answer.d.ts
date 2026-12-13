import type { Answer } from './gate.js';
export interface SshAnswerOptions {
    login: string;
    service: string;
    cert: string;
    key?: string;
    env?: NodeJS.ProcessEnv;
    keygen?: string;
    add?: string;
    ssh?: string;
}
export declare function sshAnswer(options: SshAnswerOptions): Answer;
