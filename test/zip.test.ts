import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readZipFile } from '../src/zip.js';
import { makeZip } from './helpers/zip.js';

describe('readZipFile', () => {
  const content = JSON.stringify({ host: 'example.com', port: 1234, auth: 'oidc', services: ['db'] });

  it.each([
    ['deflated with a data descriptor, as an archiver streams it', { method: 'deflate', descriptor: true }],
    ['deflated with its sizes in the local header', { method: 'deflate', descriptor: false }],
    ['stored', { method: 'stored', descriptor: false }],
  ] as const)('reads a file that is %s, among others', (_name, options) => {
    const zip = makeZip({ 'other.txt': 'something else', 'endpoint.json': content, 'last.txt': 'x' }, options);
    expect(readZipFile(zip, 'endpoint.json').toString()).toBe(content);
    expect(readZipFile(zip, 'last.txt').toString()).toBe('x');
  });

  // The programs of Info-ZIP check the helper and the reader against archives that are not ours.
  const installed = ['zip', 'unzip'].every(
    (program) => spawnSync(program, ['-v'], { stdio: 'ignore' }).error === undefined,
  );
  it.skipIf(!installed)(
    'agrees with the zip programs, in both directions (skipped where zip and unzip are not installed)',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'actions-tunnel-zip-'));
      try {
        writeFileSync(join(dir, 'endpoint.json'), content);
        // A zip that the program streams to its output, as the artifact service does, has sizes after the data.
        const made = execFileSync('zip', ['-q', '-', 'endpoint.json'], { cwd: dir, maxBuffer: 1024 * 1024 });
        expect(readZipFile(made, 'endpoint.json').toString()).toBe(content);
        const archive = join(dir, 'ours.zip');
        writeFileSync(archive, makeZip({ 'endpoint.json': content }));
        expect(execFileSync('unzip', ['-p', archive, 'endpoint.json']).toString()).toBe(content);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('says why when it is not a zip archive, or has no such file', () => {
    expect(() => readZipFile(Buffer.from('not a zip'), 'endpoint.json')).toThrow('The artifact is not a zip archive.');
    expect(() => readZipFile(Buffer.alloc(0), 'endpoint.json')).toThrow('The artifact is not a zip archive.');
    expect(() => readZipFile(makeZip({ 'a.txt': 'a' }), 'endpoint.json')).toThrow(
      'The artifact has no file named endpoint.json.',
    );
  });

  it('refuses a file that is damaged, too big, or compressed in a way that it does not read', () => {
    const zip = makeZip({ 'endpoint.json': content }, { method: 'stored', descriptor: false });
    const damaged = Buffer.from(zip);
    damaged[30 + 'endpoint.json'.length] = ~damaged[30 + 'endpoint.json'.length]! & 0xff;
    expect(() => readZipFile(damaged, 'endpoint.json')).toThrow('The file endpoint.json in the artifact is damaged.');

    const big = makeZip({ 'endpoint.json': Buffer.alloc(2 * 1024 * 1024) });
    expect(() => readZipFile(big, 'endpoint.json')).toThrow('The file endpoint.json in the artifact is too big.');

    const other = Buffer.from(zip);
    // The method of the entry in the central directory, which the entry for the one file holds at 10 bytes in.
    other.writeUInt16LE(12, other.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 10);
    expect(() => readZipFile(other, 'endpoint.json')).toThrow(
      'The file endpoint.json in the artifact uses a compression that is not supported.',
    );
  });

  it('refuses an archive that is cut, or whose entries point nowhere, or that needs zip64', () => {
    const zip = makeZip({ 'endpoint.json': content });
    const entry = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    const end = zip.indexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const brokenEntry = Buffer.from(zip);
    brokenEntry.writeUInt32LE(0, entry);
    expect(() => readZipFile(brokenEntry, 'endpoint.json')).toThrow('The artifact is not a zip archive.');
    const brokenLocal = Buffer.from(zip);
    brokenLocal.writeUInt32LE(0, 0);
    expect(() => readZipFile(brokenLocal, 'endpoint.json')).toThrow('The artifact is not a zip archive.');
    const beyond = Buffer.from(zip);
    beyond.writeUInt32LE(zip.length, entry + 42);
    expect(() => readZipFile(beyond, 'endpoint.json')).toThrow('The artifact is not a zip archive.');
    const past = Buffer.from(zip);
    past.writeUInt32LE(zip.length - 10, end + 16);
    expect(() => readZipFile(past, 'endpoint.json')).toThrow('The artifact is not a zip archive.');
    const zip64 = Buffer.from(zip);
    zip64.writeUInt16LE(0xffff, end + 10);
    expect(() => readZipFile(zip64, 'endpoint.json')).toThrow('zip64');
  });
});
