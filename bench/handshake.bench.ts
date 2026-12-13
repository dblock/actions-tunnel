import { test } from 'vitest';
import { startService, BANNER } from '../test/helpers/service.js';
import { fixedRuns, openRig, readBanner, scenario, type RigOptions } from './helpers.js';

// A client connects to a joined service through the passage and the gate, on loopback, and waits for the service's
// banner. That is a new connection with the whole handshake: TLS when it is on, a token or a certificate to prove the
// job, and the service's own greeting.
test('handshake', { timeout: 600_000 }, async ({ bench }) => {
  const handshake = (name: string, options: Omit<RigOptions, 'services'>) =>
    scenario(bench, `connect, ${name}`, async () => {
      const service = await startService();
      const rig = await openRig({ ...options, services: { db: service.port } });
      const connect = async () => {
        const banner = await readBanner(rig.services.db!);
        if (banner !== BANNER) throw new Error(`Expected the banner "${BANNER}", got "${banner}".`);
      };
      return {
        check: connect,
        run: connect,
        close: async () => {
          await rig.close();
          await service.close();
        },
      };
    });

  await bench.compare(
    handshake('auth none, no TLS', { auth: 'none', encrypt: false }),
    handshake('auth key, TLS', { auth: 'key', encrypt: true }),
    handshake('auth OIDC, no TLS', { auth: 'oidc', encrypt: false }),
    handshake('auth OIDC, TLS', { auth: 'oidc', encrypt: true }),
    fixedRuns(100),
  );
});
