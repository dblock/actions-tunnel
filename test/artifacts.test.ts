import { describe, expect, it } from 'vitest';
import { artifactOf, downloadFile, upload } from '../src/artifacts.js';
import { MemoryArtifacts } from './helpers/artifacts.js';

describe('upload and downloadFile', () => {
  it('keep a JSON file for a day unless told otherwise, or for the default retention with null', async () => {
    const artifacts = new MemoryArtifacts();
    await upload('one', { a: 1 }, artifacts.client());
    await upload('two', { b: 2 }, artifacts.client(), 'other.json', null);
    await upload('three', { c: 3 }, artifacts.client(), 'other.json', 5);
    expect(artifacts.retention).toEqual([1, undefined, 5]);
    expect(JSON.parse(await downloadFile(artifacts.client(), 1))).toEqual({ a: 1 });
    expect(JSON.parse(await downloadFile(artifacts.client(), 2, 'other.json'))).toEqual({ b: 2 });
  });

  it('download from another run when given one to find it in', async () => {
    const artifacts = new MemoryArtifacts();
    await upload('one', { a: 1 }, artifacts.client());
    const calls: unknown[] = [];
    const client = artifacts.client();
    const download = client.downloadArtifact.bind(client);
    client.downloadArtifact = (id, options) => (calls.push(options), download(id, options));
    const findBy = { token: 't', workflowRunId: 9, repositoryOwner: 'o', repositoryName: 'r' };
    await downloadFile(client, 1, undefined, findBy);
    expect(calls).toEqual([expect.objectContaining({ findBy })]);
  });
});

describe('artifactOf', () => {
  it('names an artifact after the host, the kind and the run attempt', () => {
    expect(artifactOf('endpoint')('host', '3')).toBe('host-endpoint-3');
  });
});
