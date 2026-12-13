import { test } from 'vitest';
import { startService } from '../test/helpers/service.js';
import { openRig, readBanner, fixedRuns, scenario, serviceNames } from './helpers.js';

// A channel in front of 1, 4 or 16 services, each with a banner of its own. Joining opens a passage to each service and
// passes the gate once through each. Connecting reaches one service, in a fixed order that visits them all, and checks
// that the banner is the one of the service that it asked for.
test('service routing', { timeout: 600_000 }, async ({ bench }) => {
  const channel = async (count: number) => {
    const names = serviceNames(count);
    const services = await Promise.all(names.map((name) => startService(`${name} ready`)));
    const rig = await openRig({
      auth: 'key',
      encrypt: true,
      services: Object.fromEntries(names.map((name, index) => [name, services[index]!.port])),
    });
    return {
      names,
      rig,
      close: async () => {
        await rig.close();
        await Promise.all(services.map((service) => service.close()));
      },
    };
  };

  const connect = (count: number) =>
    scenario(bench, `connect to one of ${count} service${count === 1 ? '' : 's'}`, async () => {
      const { names, rig, close } = await channel(count);
      let next = 0;
      const visit = async () => {
        const name = names[next++ % names.length]!;
        const banner = await readBanner(rig.services[name]!);
        if (banner !== `${name} ready`) throw new Error(`Asked for ${name}, got "${banner}".`);
      };
      return {
        check: async () => {
          for (let index = 0; index < count; index++) await visit();
        },
        run: visit,
        close,
      };
    });

  const join = (count: number) =>
    scenario(bench, `join ${count} service${count === 1 ? '' : 's'}`, async () => {
      const { names, rig, close } = await channel(count);
      const again = async () => {
        const joined = await rig.join();
        try {
          const joinedNames = Object.keys(joined.services);
          if (joinedNames.length !== count || !names.every((name) => joinedNames.includes(name))) {
            throw new Error('The worker did not join every service.');
          }
        } finally {
          joined.close();
        }
      };
      return { check: again, run: again, close };
    });

  await bench.compare(connect(1), connect(4), connect(16), join(1), join(4), join(16), fixedRuns(50));
});
