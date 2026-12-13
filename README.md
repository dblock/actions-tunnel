# actions-tunnel

[![Test](https://github.com/dblock/actions-tunnel/actions/workflows/test.yml/badge.svg)](https://github.com/dblock/actions-tunnel/actions/workflows/test.yml) [![Lint](https://github.com/dblock/actions-tunnel/actions/workflows/lint.yml/badge.svg)](https://github.com/dblock/actions-tunnel/actions/workflows/lint.yml) [![Package](https://github.com/dblock/actions-tunnel/actions/workflows/package.yml/badge.svg)](https://github.com/dblock/actions-tunnel/actions/workflows/package.yml)

Share a few TCP services between the jobs of a workflow run, with no account, no secrets and TLS.

GitHub Actions jobs accept no inbound connections. This project puts a service that one job runs, such as a database or a cache, behind a public tunnel and a gate that lets in only the jobs of the same run. The other jobs reach it on a local port.

## Installation

```sh
npm install actions-tunnel
```

The package needs Node.js 24 or later. The `host` and `join` actions that wrap it are still to come.

## Usage

The host puts its local services behind one channel and publishes where workers find them. A job of the same run joins the channel and gets a local address for each service.

```ts
import {
  actionsKeyCache,
  discoverChannelEndpoint,
  hostChannel,
  joinChannel,
  parseChannelEndpoint,
  parseTunnel,
  pollInterval,
} from 'actions-tunnel';

// In the job that runs a database on port 5432 and a cache on port 6379.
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
  hide: (secret) => console.log(`::add-mask::${secret}`),
});
await channel.reach();
await channel.publish();

// In the other jobs of the run.
const published = await discoverChannelEndpoint('database', 600_000, pollInterval, console.log, parseChannelEndpoint);
const joined = await joinChannel(published, {
  id: 'database',
  keyCache: actionsKeyCache,
  log: console.log,
  hide: (secret) => console.log(`::add-mask::${secret}`),
});
// Connect to joined.services.database and joined.services.cache, each a host and a port on this runner.
```

## Documentation

- [Channel](docs/channel.md): the interface, the endpoint, the scope, compatibility and lifetime.
- [Security](docs/security.md): what the gate protects, how jobs prove themselves, and encryption.

## Contributing

See [CONTRIBUTING](CONTRIBUTING.md), [DESIGN](DESIGN.md), [RELEASING](RELEASING.md), [SECURITY](SECURITY.md) and the [CHANGELOG](CHANGELOG.md).

## License

See the [MIT license](LICENSE).
