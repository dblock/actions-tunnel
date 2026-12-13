import type { Socket } from 'node:net';
import { test } from 'vitest';
import { connectTo, KIB, MIB, openRig, roundTrip, runOptions, scenario, seeded, startEcho } from './helpers.js';

// A client sends a payload through the passage and the gate to an echo service, and reads it back, on one connection
// that stays open, so that the handshake is not in the numbers. Each iteration moves the payload both ways.
test('throughput', { timeout: 900_000 }, async ({ bench }) => {
  const sizes = [
    { label: '64 KiB', size: 64 * KIB },
    { label: '1 MiB', size: MIB },
    { label: '16 MiB', size: 16 * MIB },
  ];
  const transfer = (label: string, size: number, encrypt: boolean) =>
    scenario(bench, `echo ${label}, ${encrypt ? 'TLS' : 'no TLS'}`, async () => {
      const payload = seeded(size);
      const echo = await startEcho();
      const rig = await openRig({ auth: encrypt ? 'key' : 'none', encrypt, services: { echo: echo.port } });
      let socket: Socket | undefined;
      return {
        check: async () => {
          socket = await connectTo(rig.services.echo!);
          // The first round trip compares every byte.
          await roundTrip(socket, payload, true);
        },
        run: () => roundTrip(socket!, payload, false),
        close: async () => {
          socket?.destroy();
          await rig.close();
          await echo.close();
        },
      };
    });

  await bench.compare(
    ...sizes.flatMap(({ label, size }) => [transfer(label, size, false), transfer(label, size, true)]),
    runOptions,
  );
});
