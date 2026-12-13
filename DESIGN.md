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

## Status

The code is extracted from [bored-ci](https://github.com/dblock/bored-ci) in the next pull request, and this document then describes it.
