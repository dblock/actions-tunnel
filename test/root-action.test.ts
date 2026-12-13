import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Manifest {
  name: string;
  description: string;
  branding: unknown;
  inputs: unknown;
  outputs: unknown;
  runs: unknown;
}

const read = (path: string) => parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')) as Manifest;

// The Marketplace lists the action in the root of the repository, which is the host action.
describe('the root action', () => {
  const root = read('action.yml');
  const host = read('host/action.yml');

  it('has the inputs, the outputs and the defaults of the host action', () => {
    expect(root.inputs).toEqual(host.inputs);
    expect(root.outputs).toEqual(host.outputs);
  });

  it('runs the bundles of the host action', () => {
    expect(root.runs).toEqual({ using: 'node24', main: 'host/dist/main.mjs', post: 'host/dist/post.mjs' });
  });

  it('has what the Marketplace asks for', () => {
    expect(root.name).toBe('actions-tunnel');
    expect(root.description.length).toBeLessThan(125);
    expect(root.branding).toEqual(host.branding);
  });
});
