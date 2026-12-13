# Troubleshooting

Each entry below gives a message as the step prints it, what it means, and what to do. Messages that name a service, a port or a number show yours in place of the example. The step log of `host` and `work` also replays the output of the process that holds the channel, which says what it did.

## Host

### The Host Cannot Get an OIDC Token

> The host cannot get an OIDC token, so it runs nothing rather than leave the service open; give the host and worker jobs the id-token: write permission, or set auth to key or none.

The job has no `id-token: write` permission, which `auth: auto` needs outside pull requests from forks. Add `permissions: { contents: read, id-token: write }` to the host and worker jobs, or set `auth: key`. With `auth: oidc` the message says so and only the permission fixes it.

### The Runner Has No Actions Cache

> This runner has no Actions cache to keep a key in, and auth is key, so the host runs nothing rather than leave the service open; set auth to auto, oidc or none.

`auth: key` keeps its key in the Actions cache, which this runner does not offer, as on some GitHub Enterprise Server instances. Use `auth: oidc` with the permission. With `auth: auto` in a pull request from a fork, the host warns that workers connect without proving that they belong to the run, and leaves the service open. Set `auth: oidc` to fail instead.

### The Key Could Not Be Saved

> The host could not save the key that workers prove themselves with in the Actions cache, so it runs nothing rather than leave the service open; set auth to none to run without it.

The cache did not take the key, for example because its quota is used up. Retry, or use `auth: oidc` in runs that can get a token.

### The Hold Is Not Allowed

> Input hold must be a whole number of minutes from 0 to 60, not "61".

> Input hold must not be longer than timeout, which is 60 second(s), and 2 minute(s) are longer.

`hold` is a whole number of minutes, at most 60, and not longer than the `timeout` that bounds the post step, which is in seconds. Lower `hold` or raise `timeout`.

### The Host Holds the Services Open

> The host holds the services open for 29 more minute(s).

> The time to hold the services open is over.

Not an error. The post step of `host` is holding the services because `hold` is set, and says so every minute. It ends when the time is up or a job releases the host, as in [Limits](limits.md#holding-a-run).

### Reading Auth Refusals

> Refused dblock with the key SHA256:..., because of key-not-listed.

The `host` action logs one sentence for each answer that the gate decides, and a library user gets the same facts as `auth` events. A client is told only `The ssh answer is not accepted.`, and the reason is in the host's log:

- `malformed-answer`: the client did not send `ssh:<login>:<signature>`. It is not a version of `actions-tunnel connect`.
- `login-not-allowed`: the login is not in the `allow` input. Add it, or connect as another login with `--login`.
- `bad-signature`: the signature is not for this connection, or is damaged. Connect again, and check that the client and the host are of the same release.
- `weak-rsa-key`: the key is an ssh-rsa key of fewer than 2048 bits. Use a bigger key, or an ssh-ed25519 key.
- `unsupported-key`: the key is of a type that the gate cannot check, such as ECDSA, or a hardware key. Use an ssh-ed25519 key, or an ssh-rsa key of 2048 bits or more.
- `key-not-listed`: the key is not one of the keys that `https://github.com/<login>.keys` lists. The line names the fingerprint, so compare it with the one that `connect` prints. Add the key to the account, or name another with `--key`.
- `keys-unavailable`: the host could not read the keys of the login from GitHub in time, or the login does not exist. Try again.
- `token-invalid`, `wrong-run` and `no-certificate`: a job did not prove that it belongs to the run, as [The Host Refused the Connection](#the-host-refused-the-connection) explains.

### Allowed Logins Take TLS

> The allowed logins prove themselves with a signature that is tied to the gate's certificate, which takes TLS, so the host runs nothing rather than send the traffic in the clear; set encrypt to true and auth to auto, oidc or key, or leave allow empty.

`allow` and `encrypt: false` do not go together, and neither do `allow` and `auth: none`, which has no gate. Remove `encrypt: false`, or leave `allow` empty.

### Encryption Is Off With a Key

> Workers prove themselves with a certificate when auth is key, which takes TLS, so the host runs nothing rather than send the traffic in the clear; set encrypt to true, or auth to oidc or none.

`auth: key` and `encrypt: false` do not go together. Remove `encrypt: false`.

### Nothing Listens on the Port

> Nothing listens on port 5432 for the service "db"; start the service before the channel, which waits 60 second(s) for it.

The service did not accept connections within `start-timeout`. Start it in a step before `host`, check that it listens on `127.0.0.1` and on the port that `services` names, and raise `start-timeout` when it starts slowly. A container started with `docker run --publish` can need a few seconds, which the 60 seconds cover.

### The Tunnel Did Not Open

> ssh did not report a public address within 60s.

> ssh exited with 255 before reporting a public address.

> bore exited with 1 before reporting a public address.

The tunnel server did not give an address. The last lines of its output follow the message. Run the job again, since a free server can be busy, or name another server, as in `tunnel: bore://bore.example.com`. The `bore` tunnel runs only on Linux and macOS runners, and says `actions-tunnel cannot run bore on win32 x64; use a Linux runner.` on others.

### A Service Did Not Answer Through the Tunnel

> The service "db" did not answer through the tunnel: ...

The host checks every service through its own tunnel before it publishes the address, and the reason follows the message. A reason such as `Could not reach the service` means that the service stopped, or listens on another address than `127.0.0.1`.

### The Process Did Not Become Ready

> The process that serves the channel stopped before it was ready.

> The process that serves the channel was not ready within 180 second(s).

The detached process failed or hung. The log that the step prints above the message says why. The time is `start-timeout` plus 120 seconds.

### Input Errors

> Input services must list name=port pairs, such as db=5432, cache=6379; "db" is not a name=port pair.

> Input auth must be auto, oidc, key or none, not "x".

> Input tunnel must be a kind or kind://server, not "x"; the kinds are pinggy, bore.

> Input workers must be a whole number of at least 1, not "0".

> The scope of a channel must be lower case words joined by hyphens, not "X".

> Input allow must list GitHub logins separated by commas or new lines, such as dblock, octocat; "a b" is not a login.

A bad input fails the step before anything starts, and the message says what it expects. Service names and `name` are lower case letters and digits joined by hyphens, `allow` takes GitHub logins, ports are 1 to 65535, and `workers` and the timeouts are whole numbers of at least 1.

### Fewer Workers Than Expected

> Only 2 of 3 worker(s) were done when the host stopped.

This is a warning, and it does not fail the job. The host waited for its `timeout`. A worker job failed before its `work` step started, which leaves no sign that it is done, or `workers` is more than the number of workers. Lower `timeout` to make the host give up sooner.

### Tunnels Close Before the Timeout

> Free pinggy tunnels close after 60 minutes, so the workers lose the services if they run longer.

A warning, when the host waits for workers for longer than the tunnel lasts. See [Limits](limits.md#how-long-a-tunnel-lasts).

## Connect

Messages of `npx actions-tunnel connect`, which prints a sentence and exits with 1. A mistake in the command line exits with 2.

### There Is No GitHub Token

> There is no GitHub token; set GH_TOKEN or GITHUB_TOKEN, or run gh auth login.

The command needs a token to find the run and download the endpoint. Set `GH_TOKEN`, or log in with `gh auth login`. A token that GitHub does not accept says so with `GitHub did not accept the token`, and one that lacks read access to the repository's Actions with `GitHub refused the token`.

### No Run or No Endpoint

> No run of owner/repo is in progress.

> No endpoint was published by a host named tunnel in run 3 of owner/repo; check that its host action runs, and its name input.

The repository has no run in progress, or none on the branch of `--branch`, or the runs that it has hold no host with that name. Start the workflow, give `--run` and `--name`, and check that the `host` step ran.

### The Host Does Not Allow This Login

> The host of run 42 allows no logins; set the allow input of its host action.

> The host of run 42 does not allow octocat; it allows dblock.

Add the login to the `allow` input of the host, or pass the one that it allows with `--login`.

### The Host Did Not Accept the Key

> The host did not accept the ssh key of dblock; the keys that GitHub lists for dblock must include an ssh-ed25519 key, or an ssh-rsa key of 2048 bits or more, that signs.

The key that signed is not an `ssh-ed25519` key, or an `ssh-rsa` key of 2048 bits or more, that GitHub lists for the login, or GitHub did not answer the host in time. Add the key to the account, which lists its keys at `https://github.com/<login>.keys`, or name another with `--key`. The host's log says which in a line that starts with `Refused an ssh answer:`.

### Which Key Signs

> Signing as dblock with the ssh-ed25519 key SHA256:... (dblock@laptop) from ssh-agent.

The command prints this line to standard error once for each key that signs. The fingerprint is the one that `ssh-keygen -l` and `ssh-add -l` print, so compare it with them, or with the keys that `https://github.com/<login>.keys` lists. The comment is the one of the public key, and is missing when the key has none, or when the key file is private and has no `.pub` file next to it. `from ssh-agent` means that an agent holds the key, and `from the key file` that `--key` named a file. When the host does not accept the key, this line names the key to add to the GitHub account.

### The Key Cannot Sign

> ssh-agent holds no ssh-ed25519 key or ssh-rsa key of 2048 bits or more; add one with ssh-add, or name a key file.

> Could not run ssh-keygen, which is part of OpenSSH; install it.

> "work" is not a key file, and no key of ssh-agent matches it; ssh-agent holds these supported keys: SHA256:... (dblock@laptop).

> The gate would not accept this key: The ssh-rsa key has 1024 bits, and at least 2048 are needed.

The agent is the one in `SSH_AUTH_SOCK`, or, when that has no supported key, the one that `ssh -G github.com` reports as `IdentityAgent`. Add the key to an agent with `ssh-add`, give a key file with `--key`, or install OpenSSH. Only `ssh-ed25519` keys and `ssh-rsa` keys of 2048 bits or more work in this version. The value of `--key` is a file when one exists, and otherwise the name or the fingerprint of a key of the agent, so check the spelling with `ssh-add -l`.

### The Tunnel Closed

> The tunnel closed, so the connection ended.

The host stopped, or its tunnel closed, which a free Pinggy tunnel does after 60 minutes. Run `npx actions-tunnel connect` again while the run is held.

### A Local Port Is in Use

> The local port 5432 is in use; choose another with --service name=port.

Something on your machine listens on the port that `--service` names. Choose another, or leave the port out for any free one.

## Worker

### The Host Never Published

> The host did not publish tunnel-endpoint-1 within 120 second(s); check that a host with the same name runs in this workflow.

The worker waited for its `timeout` and found no host. Check that the `name` of `work` matches the `name` of `host`, that the host job exists in the same run and attempt, and that it started within the timeout, since jobs may start in any order. Raise `timeout` when runners queue for long.

### The Host Failed

> The host failed: ...

The host could not open the channel and told its workers. The reason that follows is the host's own message, so read the host's log, and this page under Host.

### The Host Has No Such Service

> The host publishes no service "mongo"; its services are db, cache.

The `services` input of `work` names a service that the host does not share. Use the names on the left of `=` in the host's `services`.

### The Host Refused the Connection

> The host refused the connection: ...

The gate did not accept the job, and gives the reason:

- `The token is for another run.`, `another attempt of the run.` or `another repository.`: the worker belongs to a different run than the host, as when only some jobs were re-run. Run all jobs again.
- `The token is not valid: ...`: the token has expired or has another issuer.
- `The host has no service "x"; its services are ...`: the service name is wrong.
- `Could not reach the service: ...`: the service on the host stopped.

### The Signed Answer Is Not Accepted

> The host refused the connection: The ssh answer is not accepted.

The gate gives this one reason for every ssh answer that it refuses, so that a stranger learns nothing. The host's log says which it was, in a line that starts with `Refused an ssh answer:`: the login is not in `allow`, GitHub lists no supported key for it, the signing key is not one of them, the signature is for another challenge, service or certificate, or GitHub did not answer in time. Only `ssh-ed25519` keys and `ssh-rsa` keys of 2048 bits or more work in this version.

### The Job Cannot Get a Token

> This job cannot get an OIDC token to prove that it belongs to the run; give it the id-token: write permission.

The worker job lacks `permissions: id-token: write`, which `auth: auto` needs outside pull requests from forks.

### The Key Cannot Be Restored

> This worker could not restore the key that the host saved in the Actions cache to prove that it belongs to the run.

The host used `auth: key`, or `auto` in a pull request from a fork, and the worker could not read the key from the Actions cache. The worker must be in the same run and attempt, and the host must have saved the key before it published its address. The worker tries five times, two seconds apart.

### The Host Does Not Greet as a Gate

> The host did not greet this worker as a gate of actions-tunnel version 3 does.

The host runs another release of actions-tunnel or another `scope`. Use the same release and the same `scope` in `host` and `work`, as in the examples, which pin both to the same commit.

### The Host Closes the Connection

> The host closed the connection before it greeted this worker, which it does when it does not accept the certificate of this job, which has none.

The gate checks the certificate of every worker when the host uses a key. The worker did not present the right one, which is a worker of another run, or with another `scope`.

### The Certificate Is Not the Host's

> Could not open an encrypted connection to the host: the service's certificate is not the one that the host published, so someone may be in the middle of the connection.

The worker trusts only the certificate that the host published in its endpoint. The tunnel, or something on the path to it, answered with another one. Run the job again, and report it if it persists.

### The Handshake Takes Too Long

> The handshake took longer than 10 second(s).

The host did not answer a line of the handshake in time. The host's job may have ended, or its tunnel may have closed after 60 minutes. Look at the host's log.
