import type { Answer } from './gate.js';
export interface SshAnswerOptions {
    login: string;
    service: string;
    cert: string;
    file?: string;
    match?: string;
    env?: NodeJS.ProcessEnv;
    keygen?: string;
    add?: string;
}
export declare function sshAnswer(options: SshAnswerOptions): Answer;
