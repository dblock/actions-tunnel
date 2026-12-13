<img src="assets/logo.svg" alt="actions-tunnel logo: a database inside a blue tunnel, reached by three jobs over a shared line" width="107">

# actions-tunnel

[![npm version](https://img.shields.io/npm/v/actions-tunnel.svg)](https://www.npmjs.com/package/actions-tunnel) [![Test](https://github.com/dblock/actions-tunnel/actions/workflows/test.yml/badge.svg)](https://github.com/dblock/actions-tunnel/actions/workflows/test.yml) [![Lint](https://github.com/dblock/actions-tunnel/actions/workflows/lint.yml/badge.svg)](https://github.com/dblock/actions-tunnel/actions/workflows/lint.yml) [![Package](https://github.com/dblock/actions-tunnel/actions/workflows/package.yml/badge.svg)](https://github.com/dblock/actions-tunnel/actions/workflows/package.yml)

Securely share TCP services between the jobs of one GitHub Actions workflow run, with no secrets or account.

GitHub Actions jobs accept no inbound connections, so a database or a cache that one job starts cannot be reached by the others. Here the service goes behind a gate that lets in only the jobs of the same run, and the gate is exposed through a public tunnel, which is a free [Pinggy](https://pinggy.io) TCP tunnel by default. The other jobs reach the service on a local port, as if it ran on their own runner. That lets you run one database for the shards of a test suite, or share a service between jobs that run on different systems.

As an example of a concrete application, [bored-ci](https://github.com/dblock/bored-ci) shares the queue of a test suite between the jobs of a run.

```mermaid
flowchart LR
  subgraph host["Host job"]
    service[("Your service<br/>db on 5432")]
    gate["host action<br/>the gate"]
    service --- gate
  end
  tunnel{{"Public tunnel through Pinggy<br/>TLS 1.3, certificate pinned"}}
  github[("GitHub<br/>run artifacts and OIDC")]
  gate --- tunnel
  gate -. "publishes address<br/>and certificate" .-> github
  subgraph workers["Worker jobs"]
    direction TB
    subgraph macos["macOS"]
      direction LR
      portMac["work action<br/>127.0.0.1:51877"] --> testsMac["Your tests"]
    end
    subgraph linux["Linux"]
      direction LR
      portLinux["work action<br/>127.0.0.1:40305"] --> testsLinux["Your tests"]
    end
  end
  tunnel --- workers
  github -. "workers read it and prove<br/>they belong to the run" .-> workers
```

The host job starts your service, which listens only on the runner, and the `host` action in front of it. The action opens an outbound tunnel to Pinggy, since runners accept no inbound connections, and publishes the public address and the certificate of the run as an artifact. Each worker job runs the `work` action. It reads the artifact, proves that the job belongs to this run, and opens a local port for each service. The tunnel carries only encrypted traffic, and the gate checks the proof before it says anything about the services.

## Installation

Use the two actions in a workflow. There is nothing to install.

- `dblock/actions-tunnel/host` shares services that run in a job.
- `dblock/actions-tunnel/work` reaches them from other jobs.

The examples pin each action to the commit of a release, as GitHub advises, since a tag can be moved, and the comment names the release. The tag `v0` moves to each 0.x release, and also works.

The actions need a runner that supports Node.js 24 actions, which is version 2.327.1 or later of the runner. GitHub-hosted runners qualify. To use the channel from your own code, install the package, which needs Node.js 24 or later:

```sh
npm install actions-tunnel
```

## Usage

This workflow starts a web server in one job and fetches a page from it in another job.

1. In a repository on GitHub, create the file `.github/workflows/share.yml` with this content:

   ```yaml
   name: Share
   on: push
   jobs:
     host:
       runs-on: ubuntu-latest
       permissions:
         contents: read
         id-token: write
       steps:
         - run: nohup python3 -m http.server 8000 --bind 127.0.0.1 > server.log 2>&1 &
         - uses: dblock/actions-tunnel/host@6b26a5a55bdffb59eb96013ae31bccd35e71949b # v0.1.0
           with:
             services: web=8000
             workers: 1
     worker:
       runs-on: ubuntu-latest
       permissions:
         contents: read
         id-token: write
       steps:
         - id: tunnel
           uses: dblock/actions-tunnel/work@6b26a5a55bdffb59eb96013ae31bccd35e71949b # v0.1.0
         - run: curl --silent http://127.0.0.1:${{ fromJSON(steps.tunnel.outputs.ports).web }}/
   ```

2. Commit the file and push it to GitHub.
3. Open the Actions tab of the repository and open the run named Share.
4. Open the `worker` job, and then its `curl` step.

The step prints the page of the web server that runs in the `host` job, which starts with `Directory listing for /`. The `Work` step above it says where the service is, as `The service "web" is at 127.0.0.1:<port>`. To share your own service, start it in the host job, list its port in `services` as `name=port`, and connect to the port that `ports` gives for its name. [Actions](docs/actions.md) lists every input and output.

## Documentation

- [Actions](docs/actions.md): the inputs and outputs of the `host` and `work` actions, how they work, and the options that are easy to confuse.
- [Library](docs/library.md): `hostChannel` and `joinChannel`, with a short example and the exported API.
- [Limits](docs/limits.md): what the tunnel does not do, how long it lasts, and what works in pull requests from forks.
- [Troubleshooting](docs/troubleshooting.md): the error messages that you may meet and what to do about each.
- [Connect](docs/connect.md): `npx actions-tunnel connect`, which reaches the services of a run in progress, or a held failed run, from your own machine with an ssh key.
- [Tailscale](docs/tailscale.md): how this differs from the Tailscale GitHub Action, and when to use theirs.
- [Demos](docs/demos.md): four workflows that share a socket, Valkey, MongoDB and two services between jobs on Linux, macOS and Windows.
- [Channel](docs/channel.md): the interface, the endpoint, the scope, compatibility and lifetime.
- [Security](docs/security.md): what the gate protects, how jobs prove themselves, and encryption.

## Contributing

See [CONTRIBUTING](CONTRIBUTING.md), [DESIGN](DESIGN.md), [RELEASING](RELEASING.md), [SECURITY](SECURITY.md) and the [CHANGELOG](CHANGELOG.md).

## License

See the [MIT license](LICENSE).
