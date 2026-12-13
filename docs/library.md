# Library

The package `actions-tunnel` exports what the actions use, so that you can share services from your own code, such as an action of your own. Most workflows need only the [actions](actions.md).

```sh
npm install actions-tunnel
```

It needs Node.js 24 or later, and it works only inside a GitHub Actions job, since the host publishes its address as a workflow artifact and the key lives in the Actions cache.

## Example

The host puts its local services behind one channel, checks it, and publishes where workers find it:

```ts
import { actionsKeyCache, hostChannel, parseTunnel } from 'actions-tunnel';

const channel = hostChannel({
  id: 'database',
  auth: 'auto',
  encrypt: true,
  tunnel: parseTunnel('pinggy'),
  services: { database: 5432, cache: 6379 },
  keyCache: actionsKeyCache,
  cacheAvailable: true,
  log: console.log,
  warn: console.warn,
  hide: (secret) => console.log(`::add-mask::${secret}`),
});
await channel.reach();
await channel.publish();
// Keep the process running for as long as workers need the services, and then:
await channel.close();
```

A worker in another job of the run waits for the host, joins the channel, and gets a local address for each service:

```ts
import {
  actionsKeyCache,
  discoverChannelEndpoint,
  joinChannel,
  parseChannelEndpoint,
  pollInterval,
} from 'actions-tunnel';

const published = await discoverChannelEndpoint('database', 600_000, pollInterval, console.log, parseChannelEndpoint);
const joined = await joinChannel(published, {
  id: 'database',
  keyCache: actionsKeyCache,
  log: console.log,
  hide: (secret) => console.log(`::add-mask::${secret}`),
});
// Connect to joined.services.database and joined.services.cache, each a host and a port on this runner.
```

The host's `id` and the first argument of `discoverChannelEndpoint` are the name that workers find the host by, which is the `name` input of the actions. Run the host and the workers with the same release of the package, as [Channel](channel.md) says.

## Exported Functions and Types

- `hostChannel(options)` returns a `HostedChannel` with `auth`, `encrypted`, `opened`, `reach()`, `publish(extra?)` and `close()`. Its options are `id`, `auth`, `encrypt`, `tunnel`, `services`, `keyCache`, `cacheAvailable`, `log`, `warn` and `hide`, and optionally `scope`, `workspace`, `artifacts`, `env`, `time`, `tunnelTimeoutMs`, `allow`, the GitHub logins that may connect with an ssh key from outside the run, `sshKeys`, which finds the keys of a login and defaults to GitHub's list, and `onEvent`, which gets the [events](#events) of the channel. It throws at once when the run cannot be gated as `auth` asks, and when `services` is empty or holds a name that is not valid.
- `joinChannel(endpoint, options)` returns a `JoinedChannel` with `services`, a `{ host, port }` for each joined service, and `close()`. Its options are `id`, `keyCache`, `log` and `hide`, and optionally `scope`, `workspace` and `services`, the names to join, which default to every service that the host published.
- `joinOutside(endpoint, options)` joins a channel from outside its run, as `actions-tunnel connect` does: it takes an `answer` for each service, such as the one from `sshAnswer`, and optionally `ports`, and returns the same `JoinedChannel`, which can also `check()` that the gate is still there.
- `discoverChannelEndpoint`, `parseChannelEndpoint`, `pollInterval`, `publishChannelEndpoint`, `publishFailure` and `HostFailedError` publish and find the endpoint. `discoverChannelEndpoint` waits for it, and throws a `HostFailedError` as soon as the host publishes a failure.
- `actionsKeyCache` is the `KeyCache` of the Actions cache. Pass another `KeyCache` to keep the key somewhere else, for example in a test.
- `parseTunnel(value)` reads a tunnel such as `pinggy` or `bore://bore.example.com` into a `TunnelSpec`, and throws a sentence that lists the kinds when it cannot. `TUNNELS` holds the kinds, with their default server and lifetime.
- `sshAnswer(options)` returns the answer function of a client outside the run, which signs each challenge for a login with `ssh-keygen -Y sign`, from a key file or from `ssh-agent`, both named by its `key` option: a file when one exists, and otherwise the text or the `SHA256:` fingerprint of a key of the agent (the agent is the one in `SSH_AUTH_SOCK`, else the `IdentityAgent` that `ssh -G github.com` reports, which the `ssh` option names the program for). It signs for ssh-ed25519 keys and ssh-rsa keys of 2048 bits or more, and `connect` takes the same `key` option. Its `onEvent` option gets a `key` event after the key signs, for every answer, so report it once for each fingerprint. `connect` takes `onEvent` too and does that, passing each key event once, and `actions-tunnel connect` prints it. `parseAllow` reads the `allow` input. [Security](security.md#people-outside-the-run) says what is signed.
- `parseAuth` and `parseEncrypt` read the `auth` and `encrypt` inputs, and `checkScope` and `DEFAULT_SCOPE` handle the scope.
- `publishRelease(name)` tells a host that holds its services open, as `finishHost` does with its `holdMs` option, that whoever needed them is done, so that it stops holding.
- `startHost`, `serveHost`, `finishHost`, `startJoin`, `serveJoin`, `finishJoin` and `filesOf` run a channel beyond the step that opens it, as the actions do. [Channel](channel.md) describes them.
- The types `TunnelEvent`, `KeyEvent`, `AuthEvent`, `AuthReason`, `ConnectionEvent`, `TunnelStateEvent`, `EventHandler`, `Auth`, `OutsideOptions`, `SshAnswerOptions`, `KeyFetcher`, `AuthInput`, `ChannelEndpoint`, `Endpoint`, `Files`, `State`, `HostOptions`, `JoinOptions`, `HostedChannel`, `JoinedChannel`, `KeyCache`, `Tunnel`, `TunnelKind`, `TunnelSpec` and the options of the lifecycle functions are exported too.

## Events

The `onEvent` option of `hostChannel`, `serveHost`, `sshAnswer` and `connect` gets one typed event for each thing that happens, so a program does not have to read log lines. The events are a union with a `type` field, `TunnelEvent`, and `log` stays for lines that people read. `onEvent` replaces the `onConnection` option: read the `connection` events instead.

```ts
const hosted = hostChannel({
  // ...
  onEvent: (event) => {
    if (event.type === 'auth' && !event.accepted) console.log(`Refused: ${event.reason}`);
  },
});
```

| Type         | Reported by               | Fields                                                                                                                                                                                        |
| ------------ | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`        | `sshAnswer` and `connect` | `login` when known, `keyType` (`ssh-ed25519` or `ssh-rsa`), `fingerprint` (`SHA256:...`, as `ssh-keygen -l` prints it), `comment` when the key has one, and `source` (`agent` or `key-file`). |
| `auth`       | the gate of `hostChannel` | `accepted`, and `login` and `fingerprint` of the ssh key when known, and `reason` when `accepted` is false. One for each answer that the gate decides, whoever gives it.                      |
| `connection` | the gate of `hostChannel` | `state` (`open` or `close`), `service`, `login` for an ssh login, and on `close` `durationMs`, `bytesIn` (from the client to the service) and `bytesOut` (from the service to the client).    |
| `tunnel`     | `hostChannel`             | `state` (`starting`, `ready` or `closed`) and `provider`, the kind of tunnel, such as `pinggy`. The address is not in it.                                                                     |

The reasons of a refused `auth` event are stable codes:

| Reason              | Meaning                                                                                 |
| ------------------- | --------------------------------------------------------------------------------------- |
| `malformed-answer`  | The answer is not in the form that the gate expects.                                    |
| `login-not-allowed` | The ssh login is not in `allow`, or is not a login.                                     |
| `bad-signature`     | The signature does not match this challenge, service and gate, or cannot be read.       |
| `weak-rsa-key`      | The ssh-rsa key has fewer than 2048 bits.                                               |
| `unsupported-key`   | The key is of a type that the gate does not check, or an ssh-rsa key that is too large. |
| `key-not-listed`    | The key is not one of the keys that GitHub lists for the login.                         |
| `keys-unavailable`  | The gate could not read the keys that GitHub lists for the login.                       |
| `token-invalid`     | The OIDC token is not valid for this challenge.                                         |
| `wrong-run`         | The OIDC token is of another repository, run or attempt.                                |
| `no-certificate`    | The client did not show the certificate of this run.                                    |
| `refused`           | Any other refusal.                                                                      |

A job that proves itself with the run's key or an OIDC token has no `login`. A handler that throws, or returns a promise that rejects, is ignored, so it cannot break the tunnel. A handler runs on the gate's own path, so keep it quick and do not wait in it. The `host` action prints `auth`, `connection` and `tunnel` events as one sentence each in the job log. [Security](security.md#what-events-hold) says what the events never hold, and [Troubleshooting](troubleshooting.md#reading-auth-refusals) how to read a refusal.

Names of services are lower case letters and digits joined by hyphens. The library has no stability promise before 1.0, so pin the version of the package.
