# Demos

Four workflows run the `host` and `work` actions of this repository end to end, through the public tunnel. They run only on demand, as [Running the Demos](#running-the-demos) says. Their scripts live in [`demo`](../demo). In each demo the host job runs on Linux and shares a service, and three worker jobs, one on Linux, one on macOS and one on Windows, join and use it.

Each demo proves that the workers share one service, and not only that they can connect. Every worker writes its operating system to the service, and then waits for up to 5 minutes until the service holds the writes of all three workers. It fails with a sentence that names the system that never wrote when they do not arrive, and when the service holds a write that nobody should have made. A worker that reached its own copy of the service, or none, cannot pass. The host asks for three workers, so that its post step keeps the service up until all of them are done.

| Workflow        | Service                    | Auth   | Shows                                                             |
| --------------- | -------------------------- | ------ | ----------------------------------------------------------------- |
| `Demo Socket`   | A TCP service in Node.js   | `auto` | The simplest case, with no dependencies.                          |
| `Demo Valkey`   | Valkey 9.2                 | `auto` | A client with no dependencies, since any TCP client works.        |
| `Demo MongoDB`  | A standalone MongoDB 9.0   | `key`  | The official driver, and the auth that needs no OIDC token.       |
| `Demo Services` | Valkey 9.2 and MongoDB 9.0 | `auto` | One host and one worker that carry two services through one gate. |

## Socket

[`Demo Socket`](../.github/workflows/demo-socket.yml) starts [`demo/socket/server.mjs`](../demo/socket/server.mjs) in the background of the host job, on port 7777, and shares it as `echo`. Each worker says `hello <system>` to its local port, from the `ports` output of `work`, with [`demo/socket/client.mjs`](../demo/socket/client.mjs). The server answers with the line and the sorted list of the systems that have said hello to it so far, such as `echo: hello macOS (clients: Linux, macOS)`. A worker asks again until the list holds all three systems.

## Valkey

[`Demo Valkey`](../.github/workflows/demo-valkey.yml) runs `valkey/valkey:9.2` as a service container of the host job and shares port 6379 as `valkey`. The workers use [`demo/valkey/resp.mjs`](../demo/valkey/resp.mjs), a client of about 60 lines that speaks the RESP protocol with no dependencies. Each worker sends `PING`, increments a counter with `INCR`, appends its system to a list with `RPUSH`, and reads the list with `LRANGE` until it holds all three systems. It then checks that `GET` of the counter says 3.

## MongoDB

[`Demo MongoDB`](../.github/workflows/demo-mongodb.yml) runs `mongo:9.0` as a service container of the host job and shares port 27017 as `mongo`, with `auth: key`, which needs no `id-token` permission and works in pull requests from forks. The workers install the official [`mongodb`](https://www.npmjs.com/package/mongodb) driver from [`demo/mongodb`](../demo/mongodb), which has its own `package.json` and lockfile, so that the package of this repository does not depend on it. Each worker inserts a document with its system, and reads the collection until it holds three documents with distinct systems.

The server must be a standalone `mongod`, and the connection string says `directConnection=true`. The tunnel gives one address, and a replica set or a sharded cluster tells its clients to connect to the host names of its members, which do not exist outside the host job. Such a cluster does not work through a tunnel.

## Services

[`Demo Services`](../.github/workflows/demo-services.yml) shares Valkey and MongoDB with one `host` step, `services: valkey=6379, mongo=27017`, and each worker joins once. [`demo/services/check.mjs`](../demo/services/check.mjs) uses both services at once through the ports in the `ports` output of `work`, and each of them must hold the writes of all three workers.

## Running the Demos

The demos never run on pull requests or pushes. Pick one in the Actions tab of the repository: choose `Demo Socket`, `Demo Valkey`, `Demo MongoDB` or `Demo Services` in the list of workflows, press Run workflow, choose a branch and run it. From a terminal, run one with `gh workflow run "Demo Valkey" --ref <branch>`, or all four with `for demo in Socket Valkey MongoDB Services; do gh workflow run "Demo $demo" --ref <branch>; done`. GitHub lists a workflow only once its file is on the default branch, so a branch can run a demo only after the demo workflows have reached `master`. Watch a run with `gh run watch`.

## Running a Demo Locally

The scripts read the local port from the environment, and the system from `RUNNER_OS`, so that they run against any server on your machine. Start one worker for each of `Linux`, `macOS` and `Windows`, since a demo passes only when all three have written. For the socket demo, run `node demo/socket/server.mjs 7777`, and then `RUNNER_OS=Linux PORT=7777 node demo/socket/client.mjs` and the same for the other two systems. For Valkey, start a container such as `docker run --rm -p 6379:6379 valkey/valkey:9.2`, and run `RUNNER_OS=Linux PORT=6379 node demo/valkey/check.mjs`. For MongoDB, run `npm ci` in `demo/mongodb`, start `mongo:9.0` on port 27017, and run `demo/mongodb/check.mjs` with the same variables. `demo/services/check.mjs` reads `VALKEY_PORT` and `MONGO_PORT`.

The unit tests of the helpers, the socket service and the RESP client are in `test/demo`. They need no network and no containers.

[Demo Video](media/demo/README.md) says how to record a video of a real run of a demo.
