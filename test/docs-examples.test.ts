import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

const pages = ['README.md', ...readdirSync(new URL('docs/', root)).map((name) => `docs/${name}`)].filter((page) =>
  page.endsWith('.md'),
);

// The contents of the fenced yaml blocks of a page, without the indentation of the list item that holds one.
function yamlBlocks(markdown: string): string[] {
  return [...markdown.matchAll(/^( *)```ya?ml\n([\s\S]*?)\n\1```$/gm)].map(([, indent = '', body = '']) =>
    body
      .split('\n')
      .map((line) => line.slice(indent.length))
      .join('\n'),
  );
}

// Every step of a workflow that has a uses key, wherever it sits in the document.
function steps(node: unknown): Array<{ uses: string; with?: Record<string, unknown> }> {
  if (Array.isArray(node)) return node.flatMap(steps);
  if (node === null || typeof node !== 'object') return [];
  const record = node as Record<string, unknown>;
  const own = typeof record.uses === 'string' ? [record as { uses: string; with?: Record<string, unknown> }] : [];
  return [...own, ...Object.values(record).flatMap(steps)];
}

describe('the workflow examples in the Markdown', () => {
  const examples = pages.flatMap((page) => yamlBlocks(read(page)).map((block) => ({ page, block })));

  it('include at least one that uses each action', () => {
    const used = new Set(
      examples.flatMap(({ block }) => steps(parse(block)).map(({ uses }) => /actions-tunnel\/(\w+)@/.exec(uses)?.[1])),
    );
    expect(used).toContain('host');
    expect(used).toContain('work');
  });

  it.each(examples.map((example, index) => [`${example.page} block ${index + 1}`, example] as const))(
    'are valid YAML that uses real actions and inputs: %s',
    (_name, { block }) => {
      for (const step of steps(parse(block))) {
        const action = /^dblock\/actions-tunnel\/([\w-]+)@(?:[0-9a-f]{40}|v\d+)$/.exec(step.uses)?.[1];
        if (action === undefined) continue;
        expect(existsSync(new URL(`${action}/action.yml`, root)), step.uses).toBe(true);
        const { inputs = {} } = parse(read(`${action}/action.yml`)) as { inputs?: Record<string, unknown> };
        for (const input of Object.keys(step.with ?? {})) {
          expect(Object.keys(inputs), `${step.uses} has no input ${input}`).toContain(input);
        }
      }
    },
  );
});
