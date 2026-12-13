import type { Socket } from 'node:net';
import { test } from 'vitest';
import { connectTo, fixedRuns, KIB, openRig, roundTrip, scenario, seeded, startEcho } from './helpers.js';

const GROUP = 50;

// Many clients connect, each through a handshake of its own, and then all send 1 KiB at once and read it back. An
// iteration ends when the last client has its answer and leaves.
test('concurrent connections', { timeout: 900_000 }, async ({ bench }) => {
  const payload = seeded(KIB);
  const crowd = (count: number, encrypt: boolean) =>
    scenario(
      bench,
      `${count} concurrent connections, ${encrypt ? 'key, TLS' : 'none, no TLS'}`,
      async () => {
        const echo = await startEcho();
        const rig = await openRig({ auth: encrypt ? 'key' : 'none', encrypt, services: { echo: echo.port } });
        // Clients connect in groups, and each group gets through the gate before the next starts, which a listen backlog of
        // 128, such as macOS has, can take. Then all of them send at once, with every connection open.
        const crowdOf = async (compare: boolean, size = count) => {
          const sockets: Socket[] = [];
          try {
            for (let start = 0; start < size; start += GROUP) {
              const group = await Promise.all(
                Array.from({ length: Math.min(GROUP, size - start) }, () => connectTo(rig.services.echo!)),
              );
              sockets.push(...group);
              await Promise.all(group.map((socket) => roundTrip(socket, payload, compare)));
            }
            await Promise.all(sockets.map((socket) => roundTrip(socket, payload, compare)));
          } finally {
            sockets.forEach((socket) => socket.resetAndDestroy());
          }
        };
        return {
          check: () => crowdOf(true, Math.min(count, 100)),
          run: () => crowdOf(true),
          close: async () => {
            await rig.close();
            await echo.close();
          },
        };
      },
      count >= 500,
    );

  await bench.compare(...[10, 100, 500].flatMap((count) => [crowd(count, false), crowd(count, true)]), fixedRuns(3));
});
