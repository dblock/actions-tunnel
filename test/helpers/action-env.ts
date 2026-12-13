import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';

// Runs an action's code as the runner would: the inputs are environment variables, and outputs and saved state go to
// the files that the runner names. The runner's temporary directory is a new one.
export function actionEnv(inputs: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'actions-tunnel-action-'));
  const output = join(dir, 'output');
  const state = join(dir, 'state');
  writeFileSync(output, '');
  writeFileSync(state, '');
  vi.stubEnv('RUNNER_TEMP', dir);
  vi.stubEnv('GITHUB_OUTPUT', output);
  vi.stubEnv('GITHUB_STATE', state);
  for (const [name, value] of Object.entries(inputs)) vi.stubEnv(`INPUT_${name.toUpperCase()}`, value);
  return {
    dir,
    outputs: () => commands(output),
    // What the main step saved, which the post step reads back.
    states: () => commands(state),
    // Gives the post step the state that the main step saved.
    carryState() {
      for (const [name, value] of Object.entries(commands(state))) vi.stubEnv(`STATE_${name}`, value);
    },
  };
}

// Reads a file of runner commands, written as name<<delimiter, the value, and the delimiter.
function commands(file: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = readFileSync(file, 'utf8').split('\n');
  for (let index = 0; index < lines.length; index++) {
    const match = /^(.+)<<(.+)$/.exec(lines[index]!);
    if (!match) continue;
    const end = lines.indexOf(match[2]!, index + 1);
    result[match[1]!] = lines.slice(index + 1, end).join('\n');
    index = end;
  }
  return result;
}
