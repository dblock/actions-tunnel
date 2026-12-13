import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { pinActions, pinCheckout, pinnedFiles } from '../scripts/pin-actions.mjs';

const sha = '0123456789abcdef0123456789abcdef01234567';
const old = 'fedcba9876543210fedcba9876543210fedcba98';

describe('pinActions', () => {
  it('pins a tag to the commit and names the release', () => {
    expect(pinActions('uses: dblock/actions-tunnel/host@v0\n', sha, '0.1.1')).toBe(
      `uses: dblock/actions-tunnel/host@${sha} # v0.1.1\n`,
    );
    expect(pinActions('uses: dblock/actions-tunnel/work@v0.1.0\n', sha, '0.1.1')).toContain(`work@${sha} # v0.1.1`);
  });

  it('replaces an earlier pin with its comment, and the root action too', () => {
    const text = `a: dblock/actions-tunnel/work@${old} # v0.1.0\nb: dblock/actions-tunnel@${old} # v0.1.0\n`;
    expect(pinActions(text, sha, '0.2.0')).toBe(
      `a: dblock/actions-tunnel/work@${sha} # v0.2.0\nb: dblock/actions-tunnel@${sha} # v0.2.0\n`,
    );
  });

  it('is the same when it runs again', () => {
    const once = pinActions('uses: dblock/actions-tunnel/host@v0\n', sha, '0.1.1');
    expect(pinActions(once, sha, '0.1.1')).toBe(once);
  });

  it('leaves other actions and other text alone', () => {
    const text = 'uses: actions/checkout@v7\nuses: dblock/other/host@v0\nSee dblock/actions-tunnel on npm.\n';
    expect(pinActions(text, sha, '0.1.1')).toBe(text);
  });

  it('refuses a commit that is not a full SHA and a version that is not numeric', () => {
    expect(() => pinActions('x', 'v0.1.0', '0.1.0')).toThrow('full SHA');
    expect(() => pinActions('x', sha, 'next')).toThrow('numeric');
  });
});

describe('pinCheckout', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  it('rewrites the README and the pages of the documentation, and reports the files that changed', () => {
    const root = mkdtempSync(join(tmpdir(), 'actions-tunnel-pin-'));
    dirs.push(root);
    mkdirSync(join(root, 'docs'));
    writeFileSync(join(root, 'README.md'), 'uses: dblock/actions-tunnel/host@v0\n');
    writeFileSync(join(root, 'docs', 'a.md'), 'uses: dblock/actions-tunnel/work@v0\n');
    writeFileSync(join(root, 'docs', 'b.md'), 'No pins here.\n');
    writeFileSync(join(root, 'docs', 'c.txt'), 'uses: dblock/actions-tunnel/work@v0\n');
    expect(pinnedFiles(root)).toEqual(['README.md', 'docs/a.md', 'docs/b.md']);
    expect(pinCheckout(root, sha, '0.1.1')).toEqual(['README.md', 'docs/a.md']);
    expect(readFileSync(join(root, 'docs', 'a.md'), 'utf8')).toBe(`uses: dblock/actions-tunnel/work@${sha} # v0.1.1\n`);
    expect(readFileSync(join(root, 'docs', 'c.txt'), 'utf8')).toContain('@v0');
    expect(pinCheckout(root, sha, '0.1.1')).toEqual([]);
  });
});
