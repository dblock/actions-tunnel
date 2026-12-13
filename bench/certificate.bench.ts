import { test } from 'vitest';
import { makeCertificate } from '../src/certificate.js';
import {
  discoverChannelEndpoint,
  parseChannelEndpoint,
  publishChannelEndpoint,
  type ChannelEndpoint,
} from '../src/endpoint.js';
import { MemoryArtifacts } from '../test/helpers/artifacts.js';
import { runOptions, scenario, serviceNames } from './helpers.js';

// The host pays for a certificate once per run, and workers parse and download the endpoint once each, so these are
// the phases of starting up that do not depend on the network.
test('certificate and endpoint', { timeout: 300_000 }, async ({ bench }) => {
  const certificate = await makeCertificate();
  const endpoint = (count: number): ChannelEndpoint => ({
    host: 'tunnel.example.com',
    port: 40_000,
    auth: 'key',
    services: serviceNames(count),
    cert: certificate.cert,
  });
  const text = (count: number) => JSON.stringify({ ...endpoint(count), purpose: 'bench' });

  const parse = (count: number) =>
    scenario(bench, `parse an endpoint with ${count} service${count === 1 ? '' : 's'}`, async () => ({
      check: async () => {
        const parsed = parseChannelEndpoint(text(count));
        if (parsed.services.length !== count || parsed.cert !== certificate.cert || parsed.extra.purpose !== 'bench') {
          throw new Error('The endpoint did not parse back to what it was made from.');
        }
      },
      run: async () => void parseChannelEndpoint(text(count)),
      close: async () => undefined,
    }));

  // The artifacts are in memory, so this is the host's and the worker's own work, without GitHub's service.
  const publish = (count: number) =>
    scenario(bench, `publish and discover an endpoint with ${count} service${count === 1 ? '' : 's'}`, async () => {
      const artifacts = new MemoryArtifacts();
      const roundTrip = async () => {
        const value = endpoint(count);
        await publishChannelEndpoint('bench', value, value.auth, value.services, value.cert, {}, artifacts.client());
        return discoverChannelEndpoint('bench', 5_000, 10, () => undefined, parseChannelEndpoint, artifacts.client());
      };
      return {
        check: async () => {
          const found = await roundTrip();
          if (found.services.length !== count || found.cert !== certificate.cert) {
            throw new Error('The endpoint changed on its way through the artifacts.');
          }
        },
        run: async () => void (await roundTrip()),
        close: async () => undefined,
      };
    });

  await bench.compare(
    scenario(bench, 'make a certificate', async () => ({
      check: async () => {
        const made = await makeCertificate();
        if (!made.cert.includes('BEGIN CERTIFICATE') || !made.key.includes('PRIVATE KEY')) {
          throw new Error('The certificate is not a certificate.');
        }
      },
      run: async () => void (await makeCertificate()),
      close: async () => undefined,
    })),
    parse(1),
    parse(16),
    publish(1),
    publish(16),
    runOptions,
  );
});
