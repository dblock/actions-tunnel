<img src="assets/logo.svg" alt="actions-tunnel logo: a database inside a blue tunnel, reached by three jobs over a shared line" width="107">

# actions-tunnel

[![Test](https://github.com/dblock/actions-tunnel/actions/workflows/test.yml/badge.svg)](https://github.com/dblock/actions-tunnel/actions/workflows/test.yml) [![Lint](https://github.com/dblock/actions-tunnel/actions/workflows/lint.yml/badge.svg)](https://github.com/dblock/actions-tunnel/actions/workflows/lint.yml) [![Package](https://github.com/dblock/actions-tunnel/actions/workflows/package.yml/badge.svg)](https://github.com/dblock/actions-tunnel/actions/workflows/package.yml)

Share a few TCP services between the jobs of a workflow run, with no account, no secrets and TLS.

GitHub Actions jobs accept no inbound connections. This project puts a service that one job runs, such as a database or a cache, behind a public tunnel and a gate that lets in only the jobs of the same run. The other jobs reach it on a local port.

## Installation

Use the actions in a workflow, with no installation:

- `dblock/actions-tunnel/host@v0` shares services that run in a job.
- `dblock/actions-tunnel/join@v0` reaches them from other jobs.

Or install the package to build your own action, which needs Node.js 24 or later:

```sh
npm install actions-tunnel
```

## Usage

A host job starts a service and shares it, and worker jobs of the same run join and connect to a local port. This host shares a database that runs on its runner, and waits for three workers:

```yaml
jobs:
  host:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      - run: docker run --detach --publish 5432:5432 --env POSTGRES_PASSWORD=postgres postgres:18
      - uses: dblock/actions-tunnel/host@v0
        with:
          services: db=5432
          workers: 3
  tests:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    strategy:
      matrix:
        shard: [1, 2, 3]
    steps:
      - uses: actions/checkout@v7
      - id: tunnel
        uses: dblock/actions-tunnel/join@v0
      - run: ./run-tests ${{ matrix.shard }}
        env:
          DATABASE_URL: postgres://postgres:postgres@127.0.0.1:${{ steps.tunnel.outputs.port-db }}/postgres
```

The services listen on `127.0.0.1` in the worker, each on its own port. [Actions](docs/actions.md) lists every input and output.

The package does the same from code. The host puts its local services behind one channel and publishes where workers find them, and a worker joins the channel and gets a local address for each service.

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

- [Actions](docs/actions.md): the inputs and outputs of the `host` and `join` actions, how they work, and their limits.
- [Demos](docs/demos.md): four workflows that share a socket, Valkey, MongoDB and two services between jobs on Linux, macOS and Windows.
- [Channel](docs/channel.md): the interface, the endpoint, the scope, compatibility and lifetime.
- [Security](docs/security.md): what the gate protects, how jobs prove themselves, and encryption.

## Contributing

See [CONTRIBUTING](CONTRIBUTING.md), [DESIGN](DESIGN.md), [RELEASING](RELEASING.md), [SECURITY](SECURITY.md) and the [CHANGELOG](CHANGELOG.md).

## License

See the [MIT license](LICENSE).
