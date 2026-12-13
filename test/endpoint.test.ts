import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  artifactName,
  HostFailedError,
  discoverChannelEndpoint,
  publishLeft,
  waitForLeft,
  parseChannelEndpoint,
  pollInterval,
  publishChannelEndpoint,
  publishFailure,
  holdOpen,
  isReleased,
  publishRelease,
  releasePrefix,
} from '../src/endpoint.js';
import { MemoryArtifacts } from './helpers/artifacts.js';

describe('the channel endpoint', () => {
  it('names the artifact after the host and the run attempt', () => {
    expect(artifactName('actions-tunnel', '2')).toBe('actions-tunnel-endpoint-2');
  });

  it('carries the strings that its user adds, beside its own fields', async () => {
    const artifacts = new MemoryArtifacts();
    await publishChannelEndpoint(
      'cache',
      { host: 'bore.pub', port: 41234 },
      'key',
      ['db', 'cache'],
      undefined,
      { purpose: 'demo', note: 'hello' },
      artifacts.client(),
    );
    const published = JSON.parse([...artifacts.artifacts.get('cache-endpoint-1')!.files.values()][0]!) as object;
    expect(published).toEqual({
      purpose: 'demo',
      note: 'hello',
      host: 'bore.pub',
      port: 41234,
      auth: 'key',
      services: ['db', 'cache'],
    });

    const found = await discoverChannelEndpoint(
      'cache',
      1_000,
      10,
      () => undefined,
      parseChannelEndpoint,
      artifacts.client(),
    );
    expect(found).toEqual({
      host: 'bore.pub',
      port: 41234,
      auth: 'key',
      services: ['db', 'cache'],
      extra: { purpose: 'demo', note: 'hello' },
    });
  });

  it('carries the logins that may connect from outside the run, and nothing else about them', async () => {
    const artifacts = new MemoryArtifacts();
    await publishChannelEndpoint(
      'laptop',
      { host: 'h', port: 2 },
      'oidc',
      ['a'],
      undefined,
      { purpose: 'demo' },
      artifacts.client(),
      ['dblock', 'octo-cat'],
    );
    const found = await discoverChannelEndpoint(
      'laptop',
      1_000,
      10,
      () => undefined,
      parseChannelEndpoint,
      artifacts.client(),
    );
    expect(found).toEqual({
      host: 'h',
      port: 2,
      auth: 'oidc',
      services: ['a'],
      allow: ['dblock', 'octo-cat'],
      extra: { purpose: 'demo' },
    });
  });

  it('rejects an allow list that is not a list of logins', () => {
    for (const allow of ['dblock', [1], ['a b'], [['a']]]) {
      expect(() =>
        parseChannelEndpoint(JSON.stringify({ host: 'h', port: 1, auth: 'none', services: ['a'], allow })),
      ).toThrow('The endpoint artifact holds no endpoint');
    }
  });

  it('keeps the fields of the channel out of what its user adds, and ignores what is not a string', () => {
    const text = JSON.stringify({
      host: 'h',
      port: 1,
      auth: 'none',
      services: ['a'],
      purpose: 'demo',
      count: 3,
      nested: { a: 'b' },
    });
    expect(parseChannelEndpoint(text)).toEqual({
      host: 'h',
      port: 1,
      auth: 'none',
      services: ['a'],
      extra: { purpose: 'demo' },
    });
  });

  it('holds nothing that belongs to a user of the library: it publishes and finds an endpoint with no extra at all', async () => {
    const artifacts = new MemoryArtifacts();
    await publishChannelEndpoint(
      'bare',
      { host: 'h', port: 2 },
      'oidc',
      ['a'],
      undefined,
      undefined,
      artifacts.client(),
    );
    const found = await discoverChannelEndpoint(
      'bare',
      1_000,
      10,
      () => undefined,
      parseChannelEndpoint,
      artifacts.client(),
    );
    expect(found).toEqual({ host: 'h', port: 2, auth: 'oidc', services: ['a'], extra: {} });
  });

  it('lets its user reject what it finds, and keeps looking only for an artifact that is not there yet', async () => {
    const artifacts = new MemoryArtifacts();
    await publishChannelEndpoint('picky', { host: 'h', port: 2 }, 'none', ['a'], undefined, {}, artifacts.client());
    const lines: string[] = [];
    const parse = (text: string) => {
      const value = parseChannelEndpoint(text);
      if (value.extra.purpose === undefined) throw new Error('No purpose.');
      return value;
    };
    await expect(
      discoverChannelEndpoint('picky', 100, 10, (line) => lines.push(line), parse, artifacts.client()),
    ).rejects.toThrow('The host did not publish picky-endpoint-1 within 0 second(s)');
    expect(lines).toContain('Could not read picky-endpoint-1: No purpose.');
  });

  it('fails at once with the error that the host published', async () => {
    const artifacts = new MemoryArtifacts();
    await publishFailure('broken', 'docker run failed.', artifacts.client());
    await expect(
      discoverChannelEndpoint('broken', 60_000, 10, () => undefined, parseChannelEndpoint, artifacts.client()),
    ).rejects.toThrow(HostFailedError);
  });

  it('rejects an endpoint that holds no address, an unknown way in, no services, or a certificate that is not one', () => {
    for (const value of [
      { port: 1, auth: 'none', services: ['a'] },
      { host: 'h', port: 1, auth: 'none' },
      { host: 'h', port: 1, auth: 'none', services: [] },
      { host: 'h', port: 1, auth: 'none', services: 'a' },
      { host: 'h', port: 1, auth: 'none', services: ['A'] },
      { host: 'h', port: 1, auth: 'none', services: ['a', 7] },
      { host: 'h', port: '1', services: ['a'], auth: 'none' },
      { host: 'h', port: 1, services: ['a'], auth: 'password' },
      { host: 'h', port: 1, services: ['a'], auth: 'key', cert: 'not a certificate' },
      { host: 'h', port: 1, services: ['a'], auth: 'key', cert: 7 },
    ]) {
      expect(() => parseChannelEndpoint(JSON.stringify(value))).toThrow(
        /^The endpoint artifact holds no endpoint: \{.*\}$/,
      );
    }
  });

  it('waits a second between checks in the first minute, then five', () => {
    expect(pollInterval(0)).toBe(1_000);
    expect(pollInterval(59_999)).toBe(1_000);
    expect(pollInterval(60_000)).toBe(5_000);
  });

  it('counts the workers that are done, and goes on after a count that fails', async () => {
    const artifacts = new MemoryArtifacts();
    const lines: string[] = [];
    const client = artifacts.client();
    let calls = 0;
    const flaky = {
      ...client,
      listArtifacts: async () => {
        if (calls++ === 0) throw new Error('The artifact service is unavailable.');
        return artifacts.listArtifacts();
      },
    } as unknown as typeof client;
    await publishLeft('cache', client, 'one');
    await publishLeft('other', client, 'two');
    expect(await waitForLeft('cache', 1, 1_000, (line) => lines.push(line), flaky, 5)).toBe(1);
    expect(lines).toEqual([
      'Could not count the workers that are done: The artifact service is unavailable.',
      '0 of 1 worker(s) are done with the channel.',
      '1 of 1 worker(s) are done with the channel.',
    ]);
  });
});

describe('holding the services open', () => {
  afterEach(() => vi.useRealTimers());

  it('names the release markers apart from the markers of workers that are done', async () => {
    expect(releasePrefix('cache', '2')).toBe('cache-release-2-');
    const artifacts = new MemoryArtifacts();
    await publishLeft('cache', artifacts.client(), 'one');
    expect(await isReleased('cache', artifacts.client())).toBe(false);
    await publishRelease('other', artifacts.client(), 'x');
    expect(await isReleased('cache', artifacts.client())).toBe(false);
    await publishRelease('cache', artifacts.client(), 'y');
    expect(await isReleased('cache', artifacts.client())).toBe(true);
    expect([...artifacts.artifacts.keys()]).toContain('cache-release-1-y');
  });

  it('holds until the time is up, and says every minute how much is left', async () => {
    vi.useFakeTimers();
    const artifacts = new MemoryArtifacts();
    const lines: string[] = [];
    const held = holdOpen({
      name: 'cache',
      holdMs: 150_000,
      log: (line) => lines.push(line),
      artifacts: artifacts.client(),
    });
    await vi.advanceTimersByTimeAsync(149_000);
    expect(lines).toEqual([
      'The host holds the services open for 3 more minute(s).',
      'The host holds the services open for 2 more minute(s).',
      'The host holds the services open for 1 more minute(s).',
    ]);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(held).resolves.toBe(false);
    expect(lines.at(-1)).toBe('The time to hold the services open is over.');
  });

  it('stops at once when a job releases it, and goes on after a check that fails', async () => {
    vi.useFakeTimers();
    const artifacts = new MemoryArtifacts();
    const client = artifacts.client();
    let calls = 0;
    const flaky = {
      ...client,
      listArtifacts: async () => {
        if (calls++ === 0) throw new Error('The artifact service is unavailable.');
        return artifacts.listArtifacts();
      },
    } as unknown as typeof client;
    const lines: string[] = [];
    const held = holdOpen({ name: 'cache', holdMs: 3_600_000, log: (line) => lines.push(line), artifacts: flaky });
    await vi.advanceTimersByTimeAsync(12_000);
    // A job of the run uploads its marker, which the fake clock leaves alone.
    artifacts.artifacts.set('cache-release-1-me', { id: 9, files: new Map() });
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(held).resolves.toBe(true);
    expect(lines).toEqual([
      'The host holds the services open for 60 more minute(s).',
      'Could not look for a release: The artifact service is unavailable.',
      'The host was released, so it stops holding the services open.',
    ]);
  });
});
