import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
export const FILE = 'endpoint.json';
// Names the artifacts of one kind, each unique to a run attempt, so that re-running all jobs starts afresh.
export function artifactOf(kind) {
    return (name, attempt = process.env.GITHUB_RUN_ATTEMPT ?? '1') => `${name}-${kind}-${attempt}`;
}
// Uploads an artifact with one JSON file, kept for a day unless given another retention, or null for the
// repository's default.
export async function upload(artifact, content, artifacts, file = FILE, retentionDays = 1) {
    await inTemporaryDirectory(async (dir) => {
        await writeFile(join(dir, file), JSON.stringify(content));
        await artifacts.uploadArtifact(artifact, [join(dir, file)], dir, retentionDays === null ? {} : { retentionDays });
    });
}
async function inTemporaryDirectory(action) {
    const dir = await mkdtemp(join(tmpdir(), 'actions-tunnel-'));
    try {
        return await action(dir);
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
}
// Downloads the artifact with an id, as getArtifact finds it, in another run when given one, and returns the text of
// the JSON file that it holds.
export async function downloadFile(client, id, file = FILE, findBy) {
    return inTemporaryDirectory(async (dir) => {
        await client.downloadArtifact(id, { path: dir, ...(findBy ? { findBy } : {}) });
        return readFile(join(dir, file), 'utf8');
    });
}
