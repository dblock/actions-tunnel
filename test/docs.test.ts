import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// The names under a top-level key of an action.yml, which the manifest keeps two spaces in.
function names(manifest: string, section: 'inputs' | 'outputs'): string[] {
  const lines = manifest.split('\n');
  const start = lines.indexOf(`${section}:`);
  const body = lines.slice(start + 1);
  const end = body.findIndex((line) => /^\S/.test(line));
  return (end < 0 ? body : body.slice(0, end)).flatMap((line) => /^ {2}([a-z][a-z-]*):$/.exec(line)?.slice(1) ?? []);
}

describe.each(['host', 'join'])('the %s action', (action) => {
  const manifest = read(`${action}/action.yml`);
  const documented = read('docs/actions.md');

  it('has a main step and a post step in the bundle that the build makes', () => {
    expect(manifest).toContain('using: node24');
    expect(manifest).toContain('main: dist/main.mjs');
    expect(manifest).toContain('post: dist/post.mjs');
  });

  it('documents every input and output in docs/actions.md', () => {
    const declared = [...names(manifest, 'inputs'), ...names(manifest, 'outputs')];
    expect(declared.length).toBeGreaterThan(3);
    for (const name of declared) expect(documented, `${action} ${name}`).toContain(`\`${name}\``);
  });

  it('writes the defaults of its inputs into the documentation too', () => {
    for (const [, name, value] of manifest.matchAll(/^ {2}([a-z-]+):\n(?: {4}.*\n)*? {4}default: '?([^'\n]+)'?$/gm)) {
      expect(documented, `${action} ${name}`).toMatch(new RegExp(`\\\`${name}\\\`[^\\n]*\\\`${value}\\\``));
    }
  });
});
