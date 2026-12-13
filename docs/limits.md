# Limits

actions-tunnel shares a few TCP services between the jobs of one workflow run. It is not a network, and these limits follow from that.

## What It Is Not

- **TCP only.** There is no UDP, so a service that speaks UDP, such as DNS, does not work.
- **No IP routing, no DNS names and no access rules.** Workers get one `127.0.0.1` port for each service that the host names, and nothing else on the host's network. A project that needs more is better served by a VPN. [Tailscale](tailscale.md) compares the two.
- **Workers do not reach each other.** Every connection goes from a worker to the host.
- **Nothing outlives the run.** The channel lasts as long as the host job, and it ends when the host's job does.
- **Not infrastructure outside the run.** The services must run on the host's runner, on the ports that `services` names.

## How Long a Tunnel Lasts

The free Pinggy tunnel, which is the default, closes after 60 minutes, and the services go with it. The host warns when it waits for `workers` with a `timeout` longer than that. A run that needs longer can use `tunnel: bore`, whose default server is `bore.pub`, or a `bore` server of your own, as in `tunnel: bore://bore.example.com`. This project sets no limit on `bore` tunnels, and what the server does is up to its operator.

## Services That Do Not Work

A service works when its clients keep talking to the address that they connected to. A service that sends its clients to the host names of other members does not:

- Standalone databases, such as a single PostgreSQL, MySQL, Valkey, Redis or MongoDB `mongod`, work. A MongoDB client needs `directConnection=true`.
- MongoDB replica sets and sharded clusters do not work, since they tell their clients to connect to the host names of their members, which do not exist outside the host job.
- Services that open further connections to other ports of the host, such as FTP in passive mode, do not work, since only the ports in `services` are shared.

## Holding a Run

`hold` keeps the host's services open after its job's steps, so a person can connect to a failed run. What to know before you use it:

- **A held job costs runner minutes.** The job is still running while it holds, up to the `hold` minutes, which are at most 60 and not more than `timeout`.
- **A free Pinggy tunnel closes 60 minutes after it opens,** whatever the hold says, and the hold starts after the job's steps. Use `tunnel: bore` for a longer one.
- **Held jobs expose what the job can reach.** Whoever gets in through the gate can use every service that the host shares, and the secrets in the runner's environment are not behind the gate, so hold only runs that you can afford to open to the people that you allow.
- **Do not use it in jobs that run pull requests from forks.** Their code can ask for a hold, and runs of the base repository that a fork's author triggers should never stay open. Set `hold` only in workflows of branches and pull requests of the repository itself.
- **A hold ends** after its minutes, when a job of the run releases the host, or when a person who connected with [`actions-tunnel connect`](connect.md) has left and nobody has been connected for 2 minutes. A release is an artifact named `<name>-release-<run attempt>-<id>`, which `publishRelease` in the [library](library.md#exported-functions-and-types) uploads. A person's token cannot upload one, since the upload needs a token that belongs to the run.

## Pull Requests From Forks

Pull requests from forks get no OIDC tokens and no secrets, so the answer to a challenge cannot be a token. Pick the `auth` mode for them:

- `auto`, the default, uses OIDC tokens in every run that can get one, and a key in the Actions cache in pull requests from forks. Use it unless you have a reason not to.
- `key` uses the key in every run, so jobs need no `id-token: write`. Use it when the workflow must run in pull requests from forks and you would rather not depend on tokens. [Security](security.md#the-key-elsewhere) says why `auto` does not use it everywhere.
- `oidc` fails in pull requests from forks. Use it to run nothing there.
- `none` leaves the service open. Use it only for a service that holds nothing that matters.

The key needs the Actions cache. A runner without one, as on some GitHub Enterprise Server instances, cannot gate a pull request from a fork with `auto`: it warns and leaves the service open, and `key` and `oidc` fail instead.

## Other Limits

- **A host job needs `workers`, or its last step ends it.** Without `workers`, the post step of `host` does not wait, and closes the services when the job ends.
- **A worker that never starts its `work` step is not counted.** The host then waits for its `timeout`, which is 15 minutes by default. Lower it for short runs.
- **Re-run all jobs together.** The address and the markers of finished workers belong to one attempt of the run. A worker in a later attempt does not find a host from an earlier one.
- **The host's address is an artifact.** It is public to everyone who can read the run, kept for a day, and holds no secret. The host publishes service names and never ports.
- **Host and workers use the same release.** [Channel](channel.md#compatibility) says what changes between releases.
