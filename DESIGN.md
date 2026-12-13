# Design

actions-tunnel lets the jobs of one workflow run share a few TCP services. One job, the host, runs the services and puts them behind a public tunnel. The other jobs join through a local passage that answers the host's gate.

## Goals

- **No account and no secrets.** A run needs nothing configured before it starts, and it works in pull requests from forks.
- **A few named services behind one gate.** One tunnel, one certificate and one handshake serve every service that the host lists, and workers reach each on a local port.
- **Encrypted by default.** The tunnel's operator can see only TLS.

## Limits

- A network. There is no UDP, no IP routing, no DNS names and no access rules, and workers do not reach each other. A project that needs those is better served by a VPN, such as the one that the Tailscale [GitHub Action](https://github.com/tailscale/github-action) joins.
- Reaching infrastructure outside the run.
- Outliving the run. A channel lasts as long as the job that hosts it, and free tunnels end earlier.

## How It Works

The tunnel, the gate, the encryption and the passage make a private channel between the jobs of a run. The host hosts it with `hostChannel` in front of a local port, and workers join it with `joinChannel`, which gives them a local address that reaches the service. Nothing in the channel knows what the service is, so the code that uses it keeps its own state and protocol.

- **Tunnel.** The `tunnel` option names a kind, optionally with a server, such as `pinggy` or `bore://bore.example.com`. Each kind lives in its own module in `src/tunnels` and is registered in `src/tunnels/index.ts` with its default server and how long its tunnels last. The host reads the public address from the tunnel's output.
- **Endpoint.** The host uploads the address in an artifact named `<id>-endpoint-<run attempt>`, which workers of the same run can list and download while the host runs, without a token. When the host fails before then, it uploads its error in the same artifact, and workers fail at once with it.
- **Gate.** The tunnel does not lead to the service directly but to a gate on the host. The gate sends each connection a new challenge, and lets it through only when the answer proves that it comes from a job of the same run: an OIDC token that GitHub issued to the job for that challenge, or, in pull requests from forks, which get no tokens, a client certificate that the host saved with its private key in the Actions cache.
- **Encryption.** The gate speaks TLS 1.3 with a certificate that the host makes for the run and publishes in the endpoint artifact. The passage trusts that certificate and no other, so the tunnel carries bytes that it can neither read nor change.
- **Passage.** Workers connect through a passage on their own runner that answers the gate for them. The host checks its own tunnel through a passage before it publishes the address, so workers only ever see an address that worked.
- **Scope.** The channel's names on the wire and in the run's cache, which are the first word of the gate's greeting, the audience of OIDC tokens, the key's cache entry and path, and the name in the certificate, come from its scope, `actions-tunnel` unless the host and the workers are given another.

[Channel](docs/channel.md) says what stays the same between releases, and [Security](docs/security.md) says what the gate protects and how the handshake works.

## Status

The package holds the channel and the tunnels, which [bored-ci](https://github.com/dblock/bored-ci) uses to share a service between its jobs. The `host` and `join` actions that wrap it are still to come.
