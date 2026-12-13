# Channel

The channel is how the jobs of a run reach a service that one of them runs. GitHub Actions jobs accept no inbound connections, so the host puts a service on its own runner behind a public tunnel, and the channel keeps everyone but the jobs of the run out of it.

The channel holds no code that belongs to a user of the library. The host and the workers use it only through two functions, `hostChannel` and `joinChannel`, which `actions-tunnel` exports. Most workflows use it through the [actions](actions.md).

## Usage

The host hosts a channel in front of named services with `hostChannel`, and publishes where workers find them. A worker joins it with the published endpoint, and connects to the local address that it gets. [Library](library.md) has an example of each and the exported API.

## Interface

- **`hostChannel`** puts a channel in front of the `services` that it is given, a record from the name of each to its local port, and needs at least one. A name is lower case letters and digits joined by hyphens. All the services share one gate, one tunnel and one certificate. It decides how workers prove themselves, saves the key when it needs one, makes the certificate, opens the gate and the tunnel, and publishes the endpoint. It fails at once when the run cannot be gated as `auth` asks, before the service starts. `reach` connects through the tunnel as a worker would, to check that every service answers, and returns the host's own local address for each, failing with the name of the service that does not answer. `publish` tells workers where the channel is, and `close` stops it.
- **`joinChannel`** takes the published endpoint and returns `services`, a local address for each service that it joins, through passages that answer the gate. It joins every service that the host published, or only those in its `services` option, and fails with the services that the host published when it is given another name. Each connection goes through the gate on its own, so a service that fails does not close the others. It fails with the gate's reason when the gate refuses the job.
- **`discoverChannelEndpoint`** waits for the host to publish its endpoint. When the host fails first, it publishes the error with `publishFailure`, and workers fail at once with a `HostFailedError` rather than wait.

The host publishes `expires`, one of its strings, with the time that a free tunnel closes, when its kind lasts only so long. A host that is told to hold its services open after its job's steps looks for a release marker while it does, an artifact named `<name>-release-<run attempt>-<id>`, which `publishRelease` uploads. It is apart from the markers of workers, so that a release is never counted as a worker that is done. The process that serves the channel also writes who is connected through the gate to a file next to its state, and the post step ends the hold when someone who connected during it has left and nobody has been connected for 2 minutes, which is how a person who cannot upload a marker ends it.

The endpoint is an artifact named `<id>-endpoint-<run attempt>` that holds the tunnel's host and port, how to get through (`oidc`, `key` or `none`), the names of the services, the certificate when the gate speaks TLS, the GitHub logins in `allow` when there are any, and any strings that the host adds. The names are a non-empty list in `services`. Their ports are the host's own and are never published. [Security](security.md) says what the gate protects.

A scope names what the channel puts on the wire and in the run's cache. It is `actions-tunnel` unless the host and the workers are given another, so that two products in one run cannot meet each other's keys.

## Hosting Beyond a Step

A step of an action ends when its process does, but a channel has to stay open for the rest of the job. So the library runs the channel in a process of its own and gives the action's steps three functions on each side.

- **`startHost`** starts that process, detached from the step, and waits until the channel is ready. It fails with the reason when it is not. **`serveHost`** is what the process runs. It opens the channel in front of the `services`, waits until every service accepts connections on its port, checks the channel through the tunnel, publishes the endpoint, and keeps the channel open until it is told to stop. **`finishHost`** runs in the post step. It waits for the workers that are expected to be done, up to a timeout, and then stops the process.
- **`startJoin`** starts the process of a worker and waits until it has joined, and returns the local port of each service. **`serveJoin`** is what the process runs. It waits for the host to publish, joins, and keeps the passages open until it is told to stop. **`finishJoin`** runs in the post step. It stops the process, which closes the passages, and then tells the host that this worker is done.

The step and the process talk through three files in the runner's temporary directory, which `filesOf` names after the side and the name of the channel. The state file holds `starting`, `ready` or `failed`, the pid of the process, and, once it is ready, the host's public address or the local port of each service that a worker joined. The log file holds the process's output. The stop file is how the post step asks the process to close.

A worker that is done leaves a marker, an artifact named `<name>-left-<run attempt>-<id>`, and the host counts the markers that it finds, which is how it knows that it can close. The host closes after its timeout too, and says how many workers were done.

When the host cannot open the channel, for example because a service never listens, it publishes the failure in the endpoint artifact and writes it to its state file, so the step fails with the reason and the workers fail at once instead of waiting for an address. A process that stops without a state, or takes longer than the start timeout, fails the step too.

An action wraps them. Its main step calls the start function, its post step calls the finish function, and the detached process runs the serve function.

## Compatibility

The host and the workers of a run must use the same release of actions-tunnel.

The gate's greeting, such as `actions-tunnel-gate 3`, carries the version of the handshake. The version changes when the handshake changes in a way that an older gate or passage cannot follow, such as another order of lines, another form of answer, or a new requirement for TLS. A worker that meets another version or scope fails at its first connection and says which it expected. The handshake is at version 3, the first with named services: the worker's answer line now names the service, which an older passage cannot send. Version 2 was the first with TLS and client certificates.

An answer that starts with `ssh:` is the one kind that `allow` adds, which a gate without `allow` does not know. It does not change the handshake: the lines, their order and the greeting are the same, so older clients and workers go on working with a newer gate, and the version stays at 3. A newer client that signs for a gate without `allow` is refused with that gate's own reason.

The endpoint artifact only grows. Readers ignore strings that they do not know. Removing a field or changing what one means is incompatible, and changes the version of the handshake too. A certificate in the endpoint means that the gate speaks TLS, so a worker that does not know the field fails at the handshake.

The TypeScript interface follows the version of the package, which has no promise of stability before 1.0.

## Lifetime

The channel lives as long as the process that hosts it. In a test on GitHub's Linux, macOS and Windows runners, a server that one step started, detached with its output ignored, stayed up through the later steps, a delay of 20 seconds, and the post step of the same action. The runner stops what is left at the end of the job.

A channel has the services that the host named, and workers reach them only through the host's tunnel, so workers cannot reach each other. Free Pinggy tunnels close after 60 minutes, and the channel ends with them.
