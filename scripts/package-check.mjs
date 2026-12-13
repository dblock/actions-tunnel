// Installs the npm package archive into an empty consumer and imports it. PACKAGE_ARCHIVE names the exact archive to
// check, as the release does; without it, the script packs a fresh one. An empty value counts as unset.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const workspace = mkdtempSync(join(tmpdir(), 'actions-tunnel-package-'));
try {
  let archive = process.env.PACKAGE_ARCHIVE?.trim();
  if (archive) {
    archive = resolve(archive);
  } else {
    // Pack into an empty directory and take the only archive, since the shape of `npm pack --json` differs between
    // npm 11, which prints an array, and npm 12, which prints an object keyed by package name.
    const destination = join(workspace, 'pack');
    mkdirSync(destination);
    execFileSync('npm', ['pack', '--pack-destination', destination], { stdio: ['ignore', 'ignore', 'inherit'] });
    const archives = readdirSync(destination).filter((name) => name.endsWith('.tgz'));
    if (archives.length !== 1) throw new Error(`npm pack made ${archives.length} archives, not one.`);
    archive = join(destination, archives[0]);
  }
  const consumer = join(workspace, 'consumer');
  mkdirSync(consumer);
  writeFileSync(join(consumer, 'package.json'), '{"private":true,"type":"module"}\n');
  execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', archive], {
    cwd: consumer,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  execFileSync(process.execPath, ['--input-type=module', '--eval', "await import('actions-tunnel')"], {
    cwd: consumer,
    stdio: 'inherit',
  });
  // The command that the package installs, which prints its usage.
  const shim = join(
    consumer,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'actions-tunnel.cmd' : 'actions-tunnel',
  );
  if (!existsSync(shim)) throw new Error('The package did not install the actions-tunnel command.');
  const usage = execFileSync(
    process.execPath,
    [join(consumer, 'node_modules', 'actions-tunnel', 'bin', 'actions-tunnel.mjs'), '--help'],
    { cwd: consumer },
  ).toString();
  if (!usage.startsWith('Usage: actions-tunnel connect <owner/repo>')) throw new Error(`Unexpected usage: ${usage}`);
  console.log(`Imported actions-tunnel and ran its command from ${archive}.`);
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
