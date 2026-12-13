# Security

Only the jobs of a run can use the service that a channel puts behind a tunnel, and the tunnel that carries it sees only encrypted bytes. Nobody outside the run can read the traffic, change it, or reach the service. This holds for pushes, for pull requests, and for pull requests from forks, with the default settings.

actions-tunnel does not protect a run from itself, and it cannot stop the tunnel from cutting a run off:

- **A run's own jobs are trusted.** Every job of the run can use the service, including jobs that run code from a pull request. The author of a pull request can change what its checks do, as in any workflow, so review a pull request before you trust its checks.
- **The tunnel can cut the connection.** Whoever runs the tunnel server can drop or delay traffic, so a run can fail or take longer. It sees that the run exists and how much traffic it carries, but not what the traffic holds, and it cannot change it.
- **A runner without the Actions cache has no gate in pull requests from forks.** The host warns there, and the service is open and not encrypted. See [Pull Requests From Forks](#pull-requests-from-forks).
- **`allow` lets outsiders in by name.** The GitHub logins that `allow` lists can reach the services from outside the run with an ssh key, so the services are only as safe as those people and their keys. Leave `allow` empty unless you want that. See [People Outside the Run](#people-outside-the-run).
- **`auth: none` turns off both the gate and the encryption,** and `encrypt: false` turns off the encryption alone, which `auth: key` does not allow.

The rest of this page says how that works and how to change it.

## Why the Service Needs a Gate

The host publishes the address of the services in a workflow artifact. On a public repository, anyone with a GitHub account can download it. The tunnel accepts connections from anywhere, so the address alone would let anyone use the service while the run lasts.

So the host puts a gate in front of the service. The gate lets a connection through only when it proves that it comes from a job of the same run. Jobs prove that in one of two ways:

- **An OIDC token.** GitHub signs a token for the job that names its repository, run and attempt. This is the strongest proof, and actions-tunnel uses it wherever jobs can get a token.
- **A key in the Actions cache.** Pull requests from forks get no tokens. There, the host makes a client certificate and a private key for the run and saves them where only that pull request's jobs can read them.

- **An ssh key from GitHub.** With `allow`, a person outside the run, such as someone on a laptop, proves that they are an allowed GitHub login with one of their ssh keys. This is in addition to the two ways above. See [People Outside the Run](#people-outside-the-run).

## Encryption

The tunnel is a server that someone else runs, so the gate does not trust it. Unless `encrypt` is `false`, whenever a gate is on, the host makes a certificate for the run and the gate speaks TLS 1.3 with it:

- **The certificate is the host's alone.** The host makes a key pair and a certificate that it signs itself, valid for two days. It keeps the private key on its runner, and never logs or publishes it.
- **Workers know it from the endpoint.** The host publishes the certificate, which is not secret, in the endpoint artifact, and only the jobs of the run can write that artifact.
- **Workers trust that certificate and no other,** whatever the tunnel's host is called. If the gate shows another, the worker refuses the connection and says that someone may be in the middle of it.
- **With `auth: key`, the gate asks for a certificate too.** It lets through only the client certificate that the host saved in the cache, in the TLS handshake, so that a client that does not have it is refused before it can send a line. That takes TLS, so the host fails with `encrypt: false` and `auth: key`.

So someone on the path cannot pose as the host, and cannot read or change what passes. The challenge, the answer and the service's traffic all go inside TLS. The last stretch, from a worker's passage to its own process on the same runner, is not encrypted.

## Permissions

Give the host and worker jobs the `id-token: write` permission, so that they can request OIDC tokens. Setting any permission removes the ones you did not name, so keep `contents: read` for `actions/checkout`:

```yaml
permissions:
  contents: read
  id-token: write
```

Without the permission, the host fails at once and says what is missing. Pull requests from forks never get the permission, and need nothing else: they use the key.

## The `auth` Option

The `auth` option of the host sets how jobs prove that they belong to the run. Workers need no option: they read how from the host.

| `auth`              | Jobs Prove Themselves With                            | The Host Fails When                                                   |
| ------------------- | ----------------------------------------------------- | --------------------------------------------------------------------- |
| `auto`, the default | OIDC tokens, and the key in pull requests from forks. | Jobs outside a pull request from a fork lack `id-token: write`.       |
| `oidc`              | OIDC tokens alone.                                    | Jobs cannot get a token, which includes all pull requests from forks. |
| `key`               | The key alone, which needs no permission, and TLS.    | The runner has no Actions cache, or `encrypt` is `false`.             |
| `none`              | Nothing. The service is open, and not encrypted.      | Never.                                                                |

Use `oidc` to run nothing in pull requests from forks. Use `key` when you would rather not give jobs the `id-token: write` permission; read [The Key Elsewhere](#the-key-elsewhere) first. Use `none` only when the service holds nothing that matters, and nobody on the tunnel's path could gain by reading or changing it:

```ts
hostChannel({ id: 'database', auth: 'oidc', ...rest });
```

## Pull Requests From Forks

Pull requests from forks get neither OIDC tokens nor secrets. For them, the host makes a client certificate and its private key for this attempt of the run. It saves them in the [Actions cache](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching) before it publishes the service's address. Workers restore them and show the certificate to the gate in the TLS handshake.

Nobody outside the pull request can get the key:

- Only jobs can restore from the cache. GitHub offers no way to download an entry from outside a run.
- GitHub keeps what a pull request's run caches for that pull request alone. Runs of the base branch and of other pull requests cannot restore it.
- The private key never crosses the tunnel. The gate lets through only that certificate, and TLS makes each client prove that it holds the key for this connection alone.
- The key's file is removed from the runner as soon as it is saved or restored, and the key is worth nothing once the run is over.

The host fails when the cache does not take the key. It does not fall back to an open service.

### Without a Cache

Some runners have no Actions cache, as on some GitHub Enterprise Server instances. In a pull request from a fork, `auto` then has no way to gate the service. It warns and leaves the service open. Set `auth` to `oidc` to fail there instead.

## People Outside the Run

A person has no OIDC token and no key from the run's cache, but they have an ssh key on GitHub. The `allow` option of the host lists GitHub logins, such as `allow: dblock, octocat`, and the gate then accepts one more kind of answer from them, in addition to whatever `auth` asks of the jobs of the run. No secret leaves their machine:

- **They sign, and never send a key.** The client runs `ssh-keygen -Y sign`, which can ask `ssh-agent` or a hardware token to sign, from the agent in `SSH_AUTH_SOCK` or the one that the ssh configuration names with `IdentityAgent`, so the private key stays where it is.
- **The signature is for one connection.** The signed message holds the gate's challenge, the name of the service and the SHA-256 fingerprint of the gate's certificate, in the namespace `actions-tunnel`. A signature cannot be used for another connection, another service, another gate, or for anything else that the key signs, such as a commit.
- **The gate checks it against GitHub.** It reads the signature in Node.js, with no `ssh-keygen` on the runner, and accepts it only when the signing key is one of the keys that `https://github.com/<login>.keys` lists for an allowed login. It asks GitHub when a client connects, waits at most five seconds, and remembers the keys of a login for a minute.
- **A login that is not allowed, a login without keys and a bad signature get the same refusal,** `The ssh answer is not accepted.`, before the gate looks for the service, so a stranger learns nothing about who is allowed or what the host shares. The host's log says why.
- **It takes TLS.** The signature names the gate's certificate, so `allow` fails with `encrypt: false`, and with `auth: none`, which has no gate. With `auth: key`, the gate lets a client without the run's client certificate go on to the handshake of lines, where only a signature from an allowed login, and not the answer of the key, is accepted.
- **Only `ssh-ed25519` keys, and `ssh-rsa` keys of 2048 bits or more, count in this version.** Other keys on a login are ignored, and a login that has none cannot connect. ECDSA keys and hardware keys of the type `sk-ssh-ed25519@openssh.com` are not supported yet, since this project cannot test their signatures.
- **RSA signatures use SHA-2 only.** The client asks `ssh-keygen` for a SHA-512 hash. The gate accepts only the signature algorithms `rsa-sha2-512` and `rsa-sha2-256` for an RSA key, and `ssh-ed25519` for an ed25519 key, and only the hashes `sha512` and `sha256`. The legacy `ssh-rsa` signature, which uses SHA-1, and any other hash are refused, and so is a signature whose type does not fit the type of its key. The signing key must also be byte for byte one of the keys that GitHub lists for the login, and keys of fewer than 2048 bits are not listed.

The people on the list can use every service of the run, so list only people who may. Their access lasts as long as the keys on GitHub do: a key that they remove stops working within a minute.

## What Events Hold

The `onEvent` option and the log of the `host` action report the `key`, `auth`, `connection` and `tunnel` events that [Library](library.md#events) lists. They hold public facts only: a login, the fingerprint of an ssh key and its comment, a service name, the time and number of bytes of a connection, a reason code, and the kind of tunnel. They never hold a signature, a challenge, an OIDC token, a certificate, the private key of the run, any key material, the path of a key file, or the public address of the tunnel. The login of an `auth` event comes from the answer, so a refused one may name a login that the client only claims. An event is for the program that hosts the channel and the job log of the host, and the client is told nothing more than before.

## The Key Elsewhere

With `auth: key`, every run uses the key, and jobs need no `id-token: write` permission.

The cache keeps the key less well outside pull requests from forks. Every pull request can restore what a run of its base branch cached. So while a push to `main` runs, the jobs of any open pull request could restore its key. That takes a pull request whose workflow goes looking for the key, during that run.

This is why `auto` does not use the key there, and fails without a token instead.

## How the Gate Works

The gate speaks [TLS](#encryption) first. Then, for each connection, it sends a line with a new random challenge, and reads one line in answer. The line is the name of the service that the client wants, a space, and the answer, such as `database <answer>`. A name holds no space, so the first space ends it, and the rest of the line is the answer, whatever it holds.

- **With OIDC tokens,** the job answers with a token that GitHub issued to it for the audience `actions-tunnel:<challenge>`. The gate checks that GitHub signed the token and that it has not expired. It also checks that the audience, repository, run and attempt match the host's own. Jobs of other runs, of another attempt of this run, and of other repositories get tokens that the gate refuses.
- **With the key,** the gate has already checked the job's client certificate in the TLS handshake, so the job only answers `certificate`.
- **With `auth: none`,** there is nothing to check, and the job answers `none`. The gate still reads the service's name, to route the connection.

The gate checks the answer first, and only then looks for the service. When the answer is right and the service exists, the gate replies `ok` and carries the connection to that service unchanged. When the service does not exist, it replies `refused` with a sentence that names the service and lists the ones that the host has, and closes the connection. When the answer is wrong, it replies `refused` with the reason and closes the connection, whatever name the client gave, so a client that fails the proof learns nothing about the services. The worker fails with the reason that it is given.

- **With an ssh key,** the person answers `ssh:<login>:<signature>`, a single token, where the signature is the base64 of the binary SSHSIG that `ssh-keygen -Y sign` makes. The gate sees it as one more kind of answer, so it works beside every `auth` that has a gate. [People Outside the Run](#people-outside-the-run) says what is signed and checked.

A token works for one challenge alone, and the tunnel only carries it inside TLS, so someone on its path cannot see it to use it again.

Workers connect to each service through a passage: a local port on their own runner that answers the gate for each connection, with the name of its service, and then carries it through. The host checks its own tunnel the same way, for every service, before it publishes the address.
