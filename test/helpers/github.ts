import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

type Run = (program: string, args: string[], options?: object) => Promise<string>;

interface HostedRelease {
  tag_name: string;
  name: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
  assets: { name: string; digest: string }[];
}

export interface HostedReleases {
  releases: Map<string, HostedRelease>;
  assets: Map<string, Buffer>;
}

// Simulates `gh release` and `gh api`, which the release host runs, and keeps the hosted releases and the bytes of their
// assets. It passes every other command on, so nothing reaches GitHub.
export function simulatedGitHub(run: Run): Run & { hosted: HostedReleases } {
  const hosted: HostedReleases = { releases: new Map(), assets: new Map() };
  const command: Run = async (program, args, options) => {
    if (program !== 'gh') return run(program, args, options);
    if (args[0] === 'api') {
      const found = hosted.releases.get(args.at(-1)?.split('/').at(-1) ?? '');
      if (!found) throw Object.assign(new Error('Not found'), { stdout: 'HTTP/2.0 404 Not Found\n\n{}', code: 1 });
      return 'HTTP/2.0 200 OK\n\n' + JSON.stringify(found);
    }
    const [, verb = '', tag = '', archive = ''] = args;
    const bytes = await readFile(archive);
    const name = archive.split('/').at(-1) ?? archive;
    hosted.assets.set(name, bytes);
    const asset = { name, digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') };
    if (verb === 'create') {
      hosted.releases.set(tag, {
        tag_name: tag,
        name: args[args.indexOf('--title') + 1] ?? tag,
        body: await readFile(args[args.indexOf('--notes-file') + 1] ?? '', 'utf8'),
        draft: false,
        prerelease: false,
        assets: [asset],
      });
    } else {
      hosted.releases.get(tag)?.assets.push(asset);
    }
    return '';
  };
  return Object.assign(command, { hosted });
}
