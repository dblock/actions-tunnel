import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { GitHubReleaseHost } from 'npm-package-release';
import { ReleaseTestProject } from 'npm-package-release/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { createReleaseWorkflow } from '../npr.config.js';
import { simulatedGitHub } from './helpers/github.js';

const root = new URL('..', import.meta.url).pathname;
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
const actions = ['host', 'work'];
const bundles = ['main.mjs', 'post.mjs', 'serve.mjs'];

// A stand-in for the build, which bundles the actions with esbuild and compiles the package with tsc, and writes the
// files that the real build writes.
const build = `import { mkdirSync, writeFileSync } from 'node:fs';
for (const action of ['host', 'work']) {
  mkdirSync(action + '/dist', { recursive: true });
  for (const bundle of ['main', 'post', 'serve']) writeFileSync(action + '/dist/' + bundle + '.mjs', 'console.log("' + action + ' ' + bundle + '");\\n');
}
mkdirSync('dist', { recursive: true });
writeFileSync('dist/index.js', 'export const name = "actions-tunnel";\\n');
writeFileSync('dist/cli.js', 'export async function main() { console.log("Usage: actions-tunnel connect <owner/repo> [options]"); return 0; }\\n');
`;

const manifest = JSON.stringify(
  {
    name: 'actions-tunnel',
    version: '0.1.0',
    license: 'MIT',
    type: 'module',
    main: './dist/index.js',
    bin: { 'actions-tunnel': './bin/actions-tunnel.mjs' },
    files: ['bin', 'dist'],
    repository: { type: 'git', url: 'git+https://github.com/dblock/actions-tunnel.git' },
    scripts: {
      build: 'node build.mjs',
      test: 'node --check build.mjs',
      lint: 'node --check build.mjs',
      'package:check': 'node scripts/package-check.mjs',
    },
  },
  null,
  2,
);

const lockfile = JSON.stringify({
  name: 'actions-tunnel',
  version: '0.1.0',
  lockfileVersion: 3,
  requires: true,
  packages: { '': { name: 'actions-tunnel', version: '0.1.0', license: 'MIT' } },
});

// A changelog that opens the version that the fixture releases, with the placeholder that a release replaces.
const changelog = `# Changelog\n\n## 0.1.0 (Next)\n\n- [#1](https://example.com/pull/1): Added a feature - [@example](https://example.com/example).\n- Your contribution here.\n`;

const projects: ReleaseTestProject[] = [];
afterEach(async () => {
  await Promise.all(projects.splice(0).map((project) => project.dispose()));
});

// A checkout with the real documentation, changelog, action manifests, ignore rules and package check, a stand-in
// build, and a local remote.
async function fixture() {
  const project = await ReleaseTestProject.create();
  projects.push(project);
  await project.copyFiles(root, [
    '.gitignore',
    'README.md',
    'action.yml',
    'bin/actions-tunnel.mjs',
    'docs/actions.md',
    'docs/channel.md',
    'docs/security.md',
    'host/action.yml',
    'work/action.yml',
    'scripts/package-check.mjs',
  ]);
  // The changelog of the real checkout changes with each release, so the fixture has its own.
  await project.write('CHANGELOG.md', changelog);
  await project.write('package.json', manifest + '\n');
  await project.write('package-lock.json', lockfile + '\n');
  await project.write('build.mjs', build);
  await project.commit('Release fixture');
  const github = simulatedGitHub(project.run);
  const workflow = createReleaseWorkflow({
    ...project.services,
    host: new GitHubReleaseHost(github, 'dblock/actions-tunnel'),
  });
  return { project, github, workflow };
}

const remoteRef = async (project: ReleaseTestProject, ref: string) =>
  (await project.git('ls-remote', 'origin', ref)).trim().split(/\s/)[0] || null;

describe('the release workflow', () => {
  it('releases the actions and the package from a build commit with the bundles', { timeout: 120_000 }, async () => {
    const { project, github, workflow } = await fixture();
    const prepared = await workflow.prepare({ ...project.options });
    expect(await project.publisher.view('actions-tunnel', '0.1.0')).toBeNull();
    const result = await workflow.run({ ...project.options, env: prepared.runtime.env });
    expect(result.verification).toBe('verified');

    // The tag is the build commit, on top of the release commit, and the next development commit follows the release.
    const [zip, tarball] = result.artifacts ?? [];
    const tagged = await remoteRef(project, 'refs/tags/v0.1.0');
    expect(tagged).toBe(zip?.commit);
    expect((await project.git('rev-list', '--parents', '-n', '1', tagged ?? '')).trim()).toBe(
      `${tagged} ${result.releaseCommit}`,
    );
    expect(await remoteRef(project, 'refs/tags/v0')).toBe(tagged);
    const next = result.nextCommit ?? '';
    expect(await remoteRef(project, 'refs/heads/master')).toBe(next);
    expect((await project.git('rev-parse', `${next}~1`)).trim()).toBe(result.releaseCommit);
    expect((await project.git('show', '-s', '--format=%s', next)).trim()).toBe(
      'Prepare next development iteration, 0.1.1',
    );

    // The bundles are on the tag and never on the default branch.
    for (const action of actions) {
      for (const bundle of bundles) {
        expect(await project.remoteFile('v0.1.0', `${action}/dist/${bundle}`)).toContain(action);
        await expect(project.remoteFile('master', `${action}/dist/${bundle}`)).rejects.toThrow();
      }
    }
    expect(await project.remoteFile('v0.1.0', 'dist/index.js')).toContain('actions-tunnel');
    await expect(project.remoteFile('master', 'dist/index.js')).rejects.toThrow();

    // The changelog is dated on the tag and opens the next version on the default branch.
    const released = await project.remoteFile('v0.1.0', 'CHANGELOG.md');
    expect(released).toMatch(/^## 0\.1\.0 \(\d{4}\/\d{2}\/\d{2}\)$/m);
    expect(released).not.toContain('Your contribution here');
    expect(await project.remoteFile('master', 'CHANGELOG.md')).toMatch(
      /^## 0\.1\.1 \(Next\)\n\n- Your contribution here\.\n\n## 0\.1\.0 \(/m,
    );
    expect(JSON.parse(await project.remoteFile('v0.1.0', 'package.json')).version).toBe('0.1.0');
    expect(JSON.parse(await project.remoteFile('master', 'package.json')).version).toBe('0.1.1');

    // The documentation on the default branch pins the build commit of the release, which the tag has, and the
    // documentation in the tag keeps the pins that it had.
    const pin = new RegExp(`dblock/actions-tunnel/(host|work)@${tagged} # v0\\.1\\.0`);
    expect(await project.remoteFile('master', 'README.md')).toMatch(pin);
    expect(await project.remoteFile('master', 'docs/actions.md')).toMatch(pin);
    for (const path of ['README.md', 'docs/actions.md']) {
      expect(await project.remoteFile('v0.1.0', path), path).not.toContain(tagged ?? '');
    }

    // The archives are the exact bytes that were published and hosted.
    expect([zip?.filename, tarball?.filename]).toEqual(['actions-tunnel-v0.1.0.zip', 'actions-tunnel-0.1.0.tgz']);
    const packed = await readFile(project.publisher.archive('actions-tunnel', '0.1.0'));
    expect(packed).toEqual(await readFile(join(project.artifacts, 'actions-tunnel-0.1.0.tgz')));
    expect(github.hosted.assets.get('actions-tunnel-0.1.0.tgz')).toEqual(packed);
    expect(github.hosted.assets.get('actions-tunnel-v0.1.0.zip')).toEqual(
      await readFile(join(project.artifacts, 'actions-tunnel-v0.1.0.zip')),
    );
    expect(
      github.hosted.releases
        .get('v0.1.0')
        ?.assets.map(({ name }) => name)
        .sort(),
    ).toEqual(['actions-tunnel-0.1.0.tgz', 'actions-tunnel-v0.1.0.zip']);
    const files = (await project.run('tar', ['-tzf', project.publisher.archive('actions-tunnel', '0.1.0')])).trim();
    expect(files.split('\n').sort()).toEqual([
      'package/README.md',
      'package/bin/actions-tunnel.mjs',
      'package/dist/cli.js',
      'package/dist/index.js',
      'package/package.json',
    ]);
    expect(await project.git('status', '--porcelain')).toBe('');
  });

  it('refuses to release an action archive without its bundles', { timeout: 120_000 }, async () => {
    const { project, workflow } = await fixture();
    await project.write('build.mjs', build.replace("['main', 'post', 'serve']", "['main', 'post']"));
    await project.commit('Drop a bundle');
    await expect(workflow.run({ ...project.options })).rejects.toThrow(/serve\.mjs/);
    expect(await remoteRef(project, 'refs/tags/v0.1.0')).toBeNull();
  });
});

describe('the documentation pins', () => {
  it('are full commits of one release, which the comment names, and not older than the package', () => {
    const major = packageJson.version.split('.')[0];
    const shas = new Set<string>();
    for (const path of ['README.md', 'docs/actions.md', 'docs/connect.md']) {
      const uses = [
        ...readFileSync(join(root, path), 'utf8').matchAll(/dblock\/actions-tunnel\/(?:host|work)@\S+.*$/gm),
      ];
      expect(uses.length, path).toBeGreaterThan(0);
      for (const [line] of uses) {
        const pin = /@([0-9a-f]{40}) # v(\d+)\.\d+\.\d+$/.exec(line);
        expect(pin, `${path}: ${line}`).not.toBeNull();
        expect(pin?.[2], path).toBe(major);
        shas.add(pin?.[1] ?? '');
      }
    }
    expect([...shas]).toHaveLength(1);
  });
});
