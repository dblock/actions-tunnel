# Actions

Two actions wrap [the channel](channel.md) for workflows. `host` runs in the job that has the services, such as a database, and `work` runs in the jobs that use them. Both have a main step and a post step, and they work only between jobs of the same workflow run. [Usage](../README.md#usage) in the README has a first workflow to run.

```yaml
jobs:
  host:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      # Start the service, then share it.
      - uses: dblock/actions-tunnel/host@6b26a5a55bdffb59eb96013ae31bccd35e71949b # v0.1.0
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
      - id: tunnel
        uses: dblock/actions-tunnel/work@6b26a5a55bdffb59eb96013ae31bccd35e71949b # v0.1.0
      # The service is on 127.0.0.1 at the port in ${{ fromJSON(steps.tunnel.outputs.ports).db }}.
```

## Requirements

- A runner that supports Node.js 24 actions, which is version 2.327.1 or later of the runner, since both actions declare `using: node24`. GitHub-hosted runners qualify. A self-hosted runner needs an update when it is older.
- The `id-token: write` permission in the host and worker jobs, with `auth: auto` or `oidc`. See [Permissions](#permissions).
- `ssh` on the host's runner for the default `pinggy` tunnel, which GitHub-hosted runners have. The `bore` tunnel downloads `bore`, which runs on Linux and macOS runners only.
- Workers may run on Linux, macOS or Windows.

## How They Work

The main step of `host` starts a process of its own that opens the channel in front of the services, and waits until the channel works through the tunnel, or fails with the reason. The job goes on with its other steps while the process keeps the channel open. The post step of `host` runs when the job ends, so it is where the host waits: it waits for as many workers as the `workers` input says to be done, up to the `timeout`, and then closes the channel. A host job should not end before its workers do, and the post step is what keeps it from ending.

The main step of `work` waits for the host to publish its address, up to its `timeout`, so jobs may start in any order, and starts a process that holds a local port for each service. Its post step closes the ports and tells the host that this worker is done. It does that when the job fails too, so the host does not wait for a worker that is gone.

Both actions hide the key, the tokens and the certificate's private key from the log with `core.setSecret`, and never print them. The output of the processes goes to a file that the steps print, and the log of each step says what it did.

## Host

Share the services with the `host` action in a job after the steps that start them. The services must listen on their ports on the job's runner, and the host waits for them to start.

| Input           | Default          | Description                                                                                                                                                                                                                                                          |
| --------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services`      | Required         | The services to share, as `name=port` pairs separated by commas or new lines, such as `mongo=27017, cache=6379`. A name is lower case letters and digits joined by hyphens.                                                                                          |
| `name`          | `tunnel`         | How workers find this host, which the `name` input of their `work` must match. Give each host of a workflow a name of its own. It is validated like the name of a service.                                                                                           |
| `auth`          | `auto`           | How jobs prove that they belong to the run: `auto`, `oidc`, `key` or `none`, as [Security](security.md) says.                                                                                                                                                        |
| `encrypt`       | `true`           | Whether the traffic is encrypted with TLS. `false` leaves it plain, which `auth: key` does not allow.                                                                                                                                                                |
| `tunnel`        | `pinggy`         | How to expose the services: `pinggy`, whose free tunnels close after 60 minutes, or `bore`, optionally with a server, such as `bore://bore.example.com`.                                                                                                             |
| `scope`         | `actions-tunnel` | What the channel puts on the wire and in the cache, which `work` must share.                                                                                                                                                                                         |
| `allow`         | None             | GitHub logins, separated by commas or new lines, whose ssh keys may also connect from outside the run, as [Security](security.md#people-outside-the-run) says. It takes TLS, so it does not go with `encrypt: false` or `auth: none`.                                |
| `workers`       | None             | How many workers the post step waits to be done. Without it, the post step does not wait, and closes the channel when the job ends.                                                                                                                                  |
| `hold`          | `0`              | How many minutes the post step keeps the services open after the workers are done, from 0 to 60 and not more than `timeout`, which is 5 minutes by default, so a longer hold needs a higher `timeout`. `0` closes them at once. See [Holding a Run](#holding-a-run). |
| `timeout`       | `300`            | How many seconds the post step waits for the workers. It warns, and does not fail the job, when fewer than `workers` are done.                                                                                                                                       |
| `start-timeout` | `60`             | How many seconds the services have to start listening. The step fails with the service and its port when one does not.                                                                                                                                               |

| Output    | Description                                                    |
| --------- | -------------------------------------------------------------- |
| `address` | The public host and port of the tunnel, which is not a secret. |

## Work

Use `work` in each job that uses the services. The services appear on `127.0.0.1`, each on a port of its own, and every connection to one goes through the gate.

| Input      | Default          | Description                                                                                 |
| ---------- | ---------------- | ------------------------------------------------------------------------------------------- |
| `name`     | `tunnel`         | The name of the host, as in the `name` input of its `host`.                                 |
| `services` | All of them      | The services to join, as names separated by commas or new lines.                            |
| `scope`    | `actions-tunnel` | What the channel puts on the wire and in the cache, as in the `scope` input of the host.    |
| `timeout`  | `120`            | How many seconds to wait for the host to publish its address, which the step fails without. |

| Output           | Description                                                                                                                                                                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ports`          | A JSON object from the name of each joined service to its local port, such as `{"mongo":41234}`.                                                                                                                                                                                |
| `port-<service>` | The local port of each joined service, such as `port-mongo`. There is one for each service. The action sets it without declaring it in `action.yml`, which actionlint rejects when a workflow reads it, so `fromJSON(steps.tunnel.outputs.ports).mongo` is the form that lints. |

## Options That Are Easy to Confuse

- **`auth` is how jobs prove that they belong to the run.** `auto` uses OIDC tokens, and a key in the Actions cache in pull requests from forks. `oidc` uses tokens alone and fails in those pull requests. `key` uses the key alone and needs no permission. `none` leaves the service open. Example: `auth: key` for a workflow that must run in pull requests from forks, or that you would rather not give `id-token: write`.
- **`allow` is people, and `auth` is jobs.** `auth` is how the jobs of the run prove themselves. `allow` adds GitHub logins that prove themselves with an ssh key from outside the run, such as from a laptop, and it works with every `auth` that has a gate, so `auth: auto` jobs still use OIDC while a login signs with its key. A job never needs `allow`, and a login never needs `id-token: write`. Example: `allow: dblock` to let one person connect to the services of a run.
- **`encrypt` is TLS, apart from `auth`.** It is on unless you turn it off, and `auth: none` turns it off too, since there is no gate to speak it. Example: `encrypt: false` to measure the cost of TLS, which `auth: key` does not allow.
- **`name` ties a `work` to its `host`, and `scope` keeps products apart.** Give each host of a workflow its own `name`, and give its workers the same. Change `scope` only when two products that both use actions-tunnel share a run. Example: a second host with `name: cache` next to the default `tunnel`, and `name: cache` in the `work` of its workers.
- **`workers` is how many workers to wait for, and `timeout` is how long to wait.** `workers: 3` keeps the host job open until three workers have finished, or `timeout` seconds have passed. Without `workers`, the host job ends, and closes the services, when its last step does. Example: `workers: 3` with `timeout: 1800` for a test run that takes up to half an hour.
- **A service name is what workers ask for, and a port is where the service listens on the host.** Workers never see the host's port, and get a port of their own on `127.0.0.1`, which can differ in every job. Example: `services: db=5432` makes `ports` hold `{"db":41234}` in a worker, so connect to `fromJSON(steps.tunnel.outputs.ports).db`, not to 5432.
- **`hold` is how long to stay after the work, and `workers` and `timeout` are how long to wait for it.** The post step first waits for `workers`, up to `timeout`, and then holds the services open for up to `hold` minutes, so that a person can connect to a failed run. Example: `hold: 30` keeps the services for half an hour after the last worker leaves.
- **`timeout` means two things.** On `host` it is how long the post step waits for workers, 120 seconds, which is 2 minutes, by default. On `work` it is how long to wait for the host to publish its address, 300 seconds, which is 5 minutes, by default.

## Holding a Run

A failed run is gone when its job ends, and so are its services. With `hold`, the post step of `host` keeps them open for up to that many minutes after the workers have left, or at once when the host has no `workers`, so that a person can connect and look. It says every minute how much time is left. It ends sooner when a job of the run releases the host, and when someone who connected with [`actions-tunnel connect`](connect.md) has left and nobody has been connected for 2 minutes. [Limits](limits.md#holding-a-run) says what to take care of, and [Connect](connect.md) how to connect to a held run.

The post step reads `hold` when the host step starts, and a post step cannot see the outcome of the job. So `if: failure()` cannot decide it. Choose it when the run starts instead: for a manual run, take it from an input of the workflow, or hold only when someone re-runs the job with debug logging, which sets `runner.debug`:

```yaml
jobs:
  host:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: dblock/actions-tunnel/host@6b26a5a55bdffb59eb96013ae31bccd35e71949b # v0.1.0
        with:
          services: db=5432
          workers: 1
          # Hold the services for 30 minutes in a run that was re-run with debug logging.
          hold: ${{ runner.debug && 30 || 0 }}
          # A hold cannot be longer than the timeout, which is 300 seconds unless set.
          timeout: 1800
```

## Permissions

Give the host and worker jobs `id-token: write` and `contents: read` when `auth` is `auto` or `oidc`. Pull requests from forks get no tokens and need no permission, since `auto` falls back to the key in the Actions cache, and `auth: key` uses the key alone. [Security](security.md) has the details.

## Limits

[Limits](limits.md) says how long a tunnel lasts, what does not work through one, and what to use in pull requests from forks. [Troubleshooting](troubleshooting.md) lists the errors of both actions.

Only the names of the services are published, never their ports.
