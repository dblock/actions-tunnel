import * as core from '@actions/core';
import { readFile } from 'node:fs/promises';
import { message } from '../client.js';
// Runs the main or the post step of an action, and fails the step with the reason when it throws.
export async function run(step) {
    try {
        await step();
    }
    catch (error) {
        core.setFailed(message(error));
    }
}
// Prints what the detached process wrote, from a byte offset, and returns the offset to continue from. The process's
// output is a file, so a line that asks to hide a secret is passed on to the runner as such, and any other line that
// looks like a workflow command is printed as plain text.
export async function replayLog(file, from = 0) {
    const content = await readFile(file).catch(() => Buffer.alloc(0));
    const text = content.subarray(from).toString('utf8');
    for (const line of text.split('\n')) {
        if (line.startsWith('::add-mask::'))
            core.setSecret(line.slice('::add-mask::'.length));
        else if (line.trim() !== '')
            core.info(line.startsWith('::') ? ` ${line}` : line);
    }
    return content.length;
}
