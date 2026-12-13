# Design

actions-tunnel lets the jobs of one workflow run share a few TCP services. One job, the host, runs the services and puts them behind a public tunnel. The other jobs join through a local passage that answers the host's gate.

## Goals

- **No account and no secrets.** A run needs nothing configured before it starts, and it works in pull requests from forks.
- **A few named services behind one gate.** One tunnel, one certificate and one handshake serve every service that the host lists, and workers reach each on a local port.
- **Encrypted by default.** The tunnel's operator can see only TLS.

## Limits

actions-tunnel is not a network: no UDP, no IP routing, no DNS names, no access rules, and nothing outside or beyond the run. A project that needs those is better served by a VPN. [Limits](docs/limits.md) lists what users meet, and [Tailscale](docs/tailscale.md) compares this project with the VPN that the Tailscale [GitHub Action](https://github.com/tailscale/github-action) joins. Those pages are where user-facing limits live, so this document keeps only why they hold: one tunnel and one gate in front of a few named ports cannot carry what needs more than one address.

## How It Works

The tunnel, the gate, the encryption and the passage make a private channel between the jobs of a run. The host hosts it with `hostChannel` in front of named services, each a local port, and workers join it with `joinChannel`, which gives them a local address for each service. Nothing in the channel knows what the services are, so the code that uses them keeps its own state and protocol.

- **Tunnel.** The `tunnel` option names a kind, optionally with a server, such as `pinggy` or `bore://bore.example.com`. Each kind lives in its own module in `src/tunnels` and is registered in `src/tunnels/index.ts` with its default server and how long its tunnels last. The host reads the public address from the tunnel's output.
- **Endpoint.** The host uploads the address, with the names of its services and never their ports, in an artifact named `<id>-endpoint-<run attempt>`, which workers of the same run can list and download while the host runs, without a token. When the host fails before then, it uploads its error in the same artifact, and workers fail at once with it.
- **Gate.** The tunnel does not lead to the services directly but to one gate on the host, so that one tunnel, one certificate and one decision about who gets in serve every service. The gate sends each connection a new challenge, and reads one line that names the service that the client wants and answers the challenge. It lets the connection through to that service only when the answer proves that it comes from a job of the same run: an OIDC token that GitHub issued to the job for that challenge, or, in pull requests from forks, which get no tokens, a client certificate that the host saved with its private key in the Actions cache.
- **People outside the run.** The `allow` option adds GitHub logins that may connect from outside the run, such as from a laptop, which has neither an OIDC token nor the key of the run. A login signs a message with an ssh key, with `ssh-keygen -Y sign`, so that no secret leaves its machine and an agent or a hardware token can hold the key. The message holds the gate's challenge, the service and the fingerprint of the gate's certificate, so the signature is good for one connection to one service of one gate. The gate checks the SSHSIG in Node.js, so the runner needs no OpenSSH, against the keys of `github.com/<login>.keys`, and it does so before it looks for the service, as for every other proof. This is one more kind of answer, so the handshake and its version are the same. [Security](docs/security.md#people-outside-the-run) has the details.
- **Encryption.** The gate speaks TLS 1.3 with a certificate that the host makes for the run and publishes in the endpoint artifact. The passage trusts that certificate and no other, so the tunnel carries bytes that it can neither read nor change.
- **Passage.** Workers connect through a passage on their own runner that answers the gate for them, with one local port for each service that they join. Each connection goes through the gate on its own, so one service failing does not close another. The host checks its own tunnel through a passage to every service before it publishes the address, so workers only ever see an address that worked. A passage builds its TLS settings, which parse the gate's certificate and its own key, once, when its first connection needs them, and every later connection reuses them, since a passage never changes them. Building them again for each connection cost about a sixth of a handshake over TLS with a key.
- **Scope.** The channel's names on the wire and in the run's cache, which are the first word of the gate's greeting, the audience of OIDC tokens, the key's cache entry and path, and the name in the certificate, come from its scope, `actions-tunnel` unless the host and the workers are given another.

- **Actions.** A step ends when its process does, but a channel has to stay open for the rest of the job. So the main step of `host` starts a detached process that serves the channel and waits until it is ready, and the post step is where the host waits: it counts the markers that finished workers leave, up to a timeout, then holds the services open for as many minutes as `hold` says unless a job leaves a release marker, and stops the process. The `work` action does the same for a worker, and its post step leaves the marker. The steps and the process talk through three files in the runner's temporary directory, and the actions are bundled with esbuild from `src`, so a workflow runs them without installing anything. The `work` action uses the library's `joinChannel`, and the library keeps the name join for its functions, types and files, such as `startJoin` and `filesOf('join', ...)`.

- **Connect.** `actions-tunnel connect` makes a machine outside the run one more worker. It finds the run and the endpoint artifact with a GitHub token, which goes to GitHub's API alone, signs the gate's challenges as an allowed login, and opens a local port for each service through the same passages that workers use. A person cannot upload the marker that releases a held host, since artifact uploads take a token that belongs to the run, so the host's hold also ends after nobody has been connected for 2 minutes, which the command's own connections to the gate keep from happening while it runs. [Connect](docs/connect.md) says how to use it.

[Actions](docs/actions.md) lists their inputs and outputs, [Library](docs/library.md) the exported API, [Troubleshooting](docs/troubleshooting.md) their errors, [Channel](docs/channel.md) says what stays the same between releases, and [Security](docs/security.md) says what the gate protects and how the handshake works.

## Benchmarks

The benchmarks in `bench` use the benchmark mode of Vitest, which runs on tinybench, the maintained benchmark library that Vitest itself depends on, so there is nothing to add and no timer of our own. bored-ci does the same. A benchmark sets up a real host and worker on loopback through a tunnel that goes nowhere, so that what it times is the gate, the passage and TLS, and it checks that it gets the expected result, such as an echo that equals the payload, before it times anything. Inputs come from a seeded generator, and files and workspaces are in owned temporary directories.

The profiles of the throughput and handshake benchmarks, taken with `node --cpu-prof`, show where time goes. Moving 16 MiB through the gate and the passage spends nearly all of its time in the native socket writes, which include the TLS encryption, and well under one percent in the code of this package, so the way the sockets are piped is left alone. A handshake spends its own time in building the TLS settings, connecting and the TLS handshake itself, and only the first is ours to change.

The benchmarks that open many connections run a fixed number of times, not for a set time, because closed connections hold ports for a while. Nothing runs on pull requests. The workflow runs on demand, writes its table to the job summary and asserts no threshold, since shared runners vary too much to fail a change on a number.

## Logo

The logo shows what the project does: one service, a database, inside a tunnel, reached by three jobs over a shared line. The blue is the tunnel, the orange is the service, and the lighter blue is the jobs. [`scripts/logo.ts`](scripts/logo.ts) draws [`assets/logo.svg`](assets/logo.svg), which is the editable source, so there is no other artwork. The tunnel is one path with its opening cut out, because two overlapping shapes left a faint line across the opening at small sizes. Change the script and run `npm run logo`, since a test fails when the two differ. The artwork is original to this project and has the license of the repository.

## Status

The package holds the channel, the tunnels and the lifecycle of a channel that outlives its step, which [bored-ci](https://github.com/dblock/bored-ci) uses to share a service between its jobs. The `host` and `work` actions wrap it for workflows.
