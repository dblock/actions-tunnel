# Channel

The channel is how the jobs of a run reach a service that one of them runs. GitHub Actions jobs accept no inbound connections, so the host puts a service on its own runner behind a public tunnel, and the channel keeps everyone but the jobs of the run out of it.

The channel holds no code that belongs to a user of the library. The host and the workers use it only through two functions, `hostChannel` and `joinChannel`, which `actions-tunnel` exports.

## Usage

The host hosts a channel in front of named services, each a local port, and publishes where workers find them:

```ts
import { actionsKeyCache, hostChannel, parseTunnel } from 'actions-tunnel';

const channel = hostChannel({
  id: 'database',
  auth: 'auto',
  encrypt: true,
  tunnel: parseTunnel('pinggy'),
  services: { database: 5432, cache: 6379 },
  keyCache: actionsKeyCache,
  cacheAvailable: true,
  log: console.log,
  warn: console.warn,
  hide: (secret) => core.setSecret(secret),
});
await channel.reach();
await channel.publish({ kind: 'postgres' });
```

A worker joins it with the endpoint that the host published, and connects to the local address that it gets:

```ts
import {
  actionsKeyCache,
  discoverChannelEndpoint,
  joinChannel,
  parseChannelEndpoint,
  pollInterval,
} from 'actions-tunnel';

const published = await discoverChannelEndpoint('database', 600_000, pollInterval, console.log, parseChannelEndpoint);
const joined = await joinChannel(published, {
  id: 'database',
  keyCache: actionsKeyCache,
  log: console.log,
  hide: (secret) => core.setSecret(secret),
});
// Connect to joined.services.database and joined.services.cache, each a host and a port on this runner.
```

## Interface

- **`hostChannel`** puts a channel in front of the `services` that it is given, a record from the name of each to its local port, and needs at least one. A name is lower case letters and digits joined by hyphens. All the services share one gate, one tunnel and one certificate. It decides how workers prove themselves, saves the key when it needs one, makes the certificate, opens the gate and the tunnel, and publishes the endpoint. It fails at once when the run cannot be gated as `auth` asks, before the service starts. `reach` connects through the tunnel as a worker would, to check that every service answers, and returns the host's own local address for each, failing with the name of the service that does not answer. `publish` tells workers where the channel is, and `close` stops it.
- **`joinChannel`** takes the published endpoint and returns `services`, a local address for each service that it joins, through passages that answer the gate. It joins every service that the host published, or only those in its `services` option, and fails with the services that the host published when it is given another name. Each connection goes through the gate on its own, so a service that fails does not close the others. It fails with the gate's reason when the gate refuses the job.
- **`discoverChannelEndpoint`** waits for the host to publish its endpoint. When the host fails first, it publishes the error with `publishFailure`, and workers fail at once with a `HostFailedError` rather than wait.

The endpoint is an artifact named `<id>-endpoint-<run attempt>` that holds the tunnel's host and port, how to get through (`oidc`, `key` or `none`), the names of the services, the certificate when the gate speaks TLS, and any strings that the host adds. The names are a non-empty list in `services`. Their ports are the host's own and are never published. [Security](security.md) says what the gate protects.

A scope names what the channel puts on the wire and in the run's cache. It is `actions-tunnel` unless the host and the workers are given another, so that two products in one run cannot meet each other's keys.

## Compatibility

The host and the workers of a run must use the same release of actions-tunnel.

The gate's greeting, such as `actions-tunnel-gate 3`, carries the version of the handshake. The version changes when the handshake changes in a way that an older gate or passage cannot follow, such as another order of lines, another form of answer, or a new requirement for TLS. A worker that meets another version or scope fails at its first connection and says which it expected. The handshake is at version 3, the first with named services: the worker's answer line now names the service, which an older passage cannot send. Version 2 was the first with TLS and client certificates.

The endpoint artifact only grows. Readers ignore strings that they do not know. Removing a field or changing what one means is incompatible, and changes the version of the handshake too. A certificate in the endpoint means that the gate speaks TLS, so a worker that does not know the field fails at the handshake.

The TypeScript interface follows the version of the package, which has no promise of stability before 1.0.

## Lifetime

The channel lives as long as the process that hosts it. In a test on GitHub's Linux, macOS and Windows runners, a server that one step started, detached with its output ignored, stayed up through the later steps, a delay of 20 seconds, and the post step of the same action. The runner stops what is left at the end of the job.

A channel has the services that the host named, and workers reach them only through the host's tunnel, so workers cannot reach each other. Free Pinggy tunnels close after 60 minutes, and the channel ends with them.
