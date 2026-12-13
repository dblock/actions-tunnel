# Actions

Two actions wrap [the channel](channel.md) for workflows. `host` runs in the job that has the services, such as a database, and `join` runs in the jobs that use them. Both are Node.js 24 actions with a main step and a post step, and they work only between jobs of the same workflow run.

```yaml
jobs:
  host:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      # Start the service, then share it.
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
      - id: tunnel
        uses: dblock/actions-tunnel/join@v0
      # The service is on 127.0.0.1 at ${{ steps.tunnel.outputs.port-db }}.
```

## How They Work

The main step of `host` starts a process of its own that opens the channel in front of the services, and waits until the channel works through the tunnel, or fails with the reason. The job goes on with its other steps while the process keeps the channel open. The post step of `host` runs when the job ends, so it is where the host waits: it waits for as many workers as the `workers` input says to be done, up to the `timeout`, and then closes the channel. A host job should not end before its workers do, and the post step is what keeps it from ending.

The main step of `join` waits for the host to publish its address, up to its `timeout`, so jobs may start in any order, and starts a process that holds a local port for each service. Its post step closes the ports and tells the host that this worker is done. It does that when the job fails too, so the host does not wait for a worker that is gone.

Both actions hide the key, the tokens and the certificate's private key from the log with `core.setSecret`, and never print them. The output of the processes goes to a file that the steps print, and the log of each step says what it did.

## Host

Share the services with the `host` action in a job after the steps that start them. The services must listen on their ports on the job's runner, and the host waits for them to start.

| Input           | Default          | Description                                                                                                                                                                 |
| --------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `services`      | Required         | The services to share, as `name=port` pairs separated by commas or new lines, such as `mongo=27017, cache=6379`. A name is lower case letters and digits joined by hyphens. |
| `name`          | `tunnel`         | How workers find this host, which the `name` input of their `join` must match. Give each host of a workflow a name of its own. It is validated like the name of a service.  |
| `auth`          | `auto`           | How jobs prove that they belong to the run: `auto`, `oidc`, `key` or `none`, as [Security](security.md) says.                                                               |
| `encrypt`       | `true`           | Whether the traffic is encrypted with TLS. `false` leaves it plain, which `auth: key` does not allow.                                                                       |
| `tunnel`        | `pinggy`         | How to expose the services: `pinggy`, whose free tunnels close after 60 minutes, or `bore`, optionally with a server, such as `bore://bore.example.com`.                    |
| `scope`         | `actions-tunnel` | What the channel puts on the wire and in the cache, which `join` must share.                                                                                                |
| `workers`       | None             | How many workers the post step waits to be done. Without it, the post step does not wait, and closes the channel when the job ends.                                         |
| `timeout`       | `3600`           | How many seconds the post step waits for the workers. It warns, and does not fail the job, when fewer than `workers` are done.                                              |
| `start-timeout` | `60`             | How many seconds the services have to start listening. The step fails with the service and its port when one does not.                                                      |

| Output    | Description                                                    |
| --------- | -------------------------------------------------------------- |
| `address` | The public host and port of the tunnel, which is not a secret. |

## Join

Join in each job that uses the services. The services appear on `127.0.0.1`, each on a port of its own, and every connection to one goes through the gate.

| Input      | Default          | Description                                                                                 |
| ---------- | ---------------- | ------------------------------------------------------------------------------------------- |
| `name`     | `tunnel`         | The name of the host, as in the `name` input of its `host`.                                 |
| `services` | All of them      | The services to join, as names separated by commas or new lines.                            |
| `scope`    | `actions-tunnel` | What the channel puts on the wire and in the cache, as in the `scope` input of the host.    |
| `timeout`  | `600`            | How many seconds to wait for the host to publish its address, which the step fails without. |

| Output           | Description                                                                                                                                                                                                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ports`          | A JSON object from the name of each joined service to its local port, such as `{"mongo":41234}`.                                                                                                                                           |
| `port-<service>` | The local port of each joined service, such as `port-mongo`. There is one for each service, and GitHub does not let an action declare it, and actionlint rejects it, so `fromJSON(steps.join.outputs.ports).mongo` is the form that lints. |

## Permissions

Give the host and worker jobs `id-token: write` and `contents: read` when `auth` is `auto` or `oidc`. Pull requests from forks get no tokens and need no permission, since `auto` falls back to the key in the Actions cache, and `auth: key` uses the key alone. [Security](security.md) has the details.

## Limits

- The free Pinggy tunnel closes after an hour, and the services go with it. Jobs that run longer need another tunnel kind, such as a `bore` server of your own.
- A channel carries TCP between the host and the workers. It has no DNS names, so a service that sends its clients to the host names of other members cannot work through it. A MongoDB replica set is one, and a standalone `mongod`, shared as `mongo=27017`, works.
- Workers do not reach each other, and nothing outlives the run.

Only the names of the services are published, never their ports.
