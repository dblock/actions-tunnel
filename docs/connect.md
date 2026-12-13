# Connect

`npx actions-tunnel connect` makes your own machine one more worker of a run that is in progress. The host of the run keeps its services open, and you reach them on `127.0.0.1` ports, as a worker does, to look at a failed run with your own tools. The host says which GitHub logins may do that, and you prove that you are one of them with an ssh key. No secret leaves your machine.

## Requirements

- Node.js 24 or later on your machine, and OpenSSH, which has `ssh-keygen` and, for a key in an agent, `ssh-add`, and `ssh` to find a configured agent.
- A GitHub account with an `ssh-ed25519` key, or an `ssh-rsa` key of 2048 bits or more, which is listed at `https://github.com/<login>.keys`. Other kinds of key are not supported yet.
- A GitHub token that can read the repository's Actions artifacts, from `GH_TOKEN` or `GITHUB_TOKEN`, or from `gh auth login`. It finds the run and downloads the endpoint. It goes to GitHub's API alone and never to the tunnel.
- A host that lists your login in its `allow` input and, to stay open after its job's steps, a `hold`. See [Actions](actions.md#holding-a-run).

## The Host

Add `allow` to the `host` action, and `hold` when the services must outlive the job's steps. `allow` takes TLS, and a job still proves itself the way that `auth` says. This workflow holds a service for half an hour when someone starts it by hand with a hold, and tells the failed job's readers how to connect:

```yaml
name: Debug
on:
  workflow_dispatch:
    inputs:
      hold:
        description: Minutes to keep the services open after the job's steps.
        default: '30'
jobs:
  test:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      - run: docker run --detach --publish 127.0.0.1:5432:5432 --env POSTGRES_PASSWORD=postgres postgres
      - id: tunnel
        uses: dblock/actions-tunnel/host@156a43a7335db1c27ec31a084182f81698ca1cb8 # v0.2.0
        with:
          services: db=5432
          allow: dblock
          hold: ${{ inputs.hold || 0 }}
          timeout: 1800
      - run: npm test
      - if: failure()
        run: echo "Connect with npx actions-tunnel connect ${{ github.repository }} --run ${{ github.run_id }}"
```

The post step of `host` keeps the services open for up to `hold` minutes after the job's steps, whatever their outcome. A step with `if: failure()` can tell people how to connect, but it cannot turn the hold on, since the host reads `hold` when its step starts.

## The Command

From any machine with your key, name the repository:

```sh
npx actions-tunnel connect owner/repo
```

It finds the latest run of the repository that is in progress and has an endpoint, signs in as the login that your token belongs to, and prints a local address for each service and how long the tunnel lasts:

```text
Connected to run 42 of owner/repo as dblock.
db -> 127.0.0.1:41234
The tunnel closes in about 54 minute(s), at 2026-12-13T13:00:00.000Z.
Press Ctrl-C to disconnect.
```

When a key signs, the command prints one line to standard error that says which key signs, such as `Signing as dblock with the ssh-ed25519 key SHA256:... (dblock@laptop) from ssh-agent.`, or `... from the key file.` when `--key` names a file. It prints the line once for each key per run, with the public fingerprint and comment only, never the path of a file. [Troubleshooting](troubleshooting.md#which-key-signs) says how to read it.

Connect to `127.0.0.1:41234` with the client of your service, such as `psql`. It runs until you press Ctrl-C or the tunnel closes.

The key comes from the agent in `SSH_AUTH_SOCK`. When that agent has no supported key, or there is no agent, the command uses the agent that your ssh configuration names with `IdentityAgent`, as `ssh -G github.com` reports it, such as the agent of 1Password. A key in `SSH_AUTH_SOCK` always wins, and the first error is the one that you see when neither agent has a key.

Without `--key`, the first supported key of the agent signs. To choose another, give `--key` the name or the fingerprint of the key. The name is any text of its `ssh-add -L` line, such as its comment, and the fingerprint is the `SHA256:` value that `ssh-add -l` prints, with or without the `SHA256:`. The first key that matches signs, and nothing says that others matched too. When the value names an existing file, the file is the key, even if a key of the agent matches the same text. A value that starts with `SHA256:` is never read as a file. When it is no file and no key of the agent matches, the error lists the fingerprints and comments of the supported keys of the agent. RSA keys sign with `rsa-sha2-512`, and the gate never accepts the legacy SHA-1 `ssh-rsa` signature.

The option `--key` replaces `--match`, which is gone: use `--key <text>` where you used `--match <text>`.

| Option                    | Description                                                                                                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--run <id>`              | The run to connect to. Without it, the latest run in progress that has an endpoint.                                                                                                                       |
| `--branch <name>`         | Only look at the runs of this branch.                                                                                                                                                                     |
| `--name <name>`           | The name of the host, as in its `name` input. The default is `tunnel`.                                                                                                                                    |
| `--login <login>`         | The GitHub login to prove. Without it, the one that your token belongs to.                                                                                                                                |
| `--key <file-or-name>`    | A key file to sign with, public or private, or else the first key of `ssh-agent` whose `ssh-add -L` line has this text, or whose fingerprint is this. Without it, the first supported key of `ssh-agent`. |
| `--service <name>=<port>` | The local port of a service. Without it, any free port. Repeat it for more services.                                                                                                                      |

## How It Works

- The command finds the run with the GitHub API, downloads the artifact `<name>-endpoint-<attempt>` that the host published, and reads its address, its certificate and its allowed logins.
- For each connection to a local port, it signs the gate's challenge with `ssh-keygen -Y sign`, over the service and the gate's certificate, and sends the signature. [Security](security.md#people-outside-the-run) says what is signed and checked.
- Every 15 seconds it passes the gate once, to notice a tunnel that closed, which it says before it ends. A held host reads those connections too: when a person has connected, and nobody has been connected for 2 minutes since the last one left, the host stops holding. A hold also ends when its minutes are up, or when a job of the run releases the host, which is a marker artifact that only a job of the run can upload, since GitHub's artifact upload needs a token that belongs to the run, and yours does not.

## Limits and Risks

- **Anyone who can reach the tunnel gets only as far as the gate.** The gate lets through only the jobs of the run and the logins in `allow` with a key that GitHub lists for them. The signature is for one connection, one service and one gate, so a copy of it is of no use.
- **A login in `allow` can use every service of the run,** as long as the key is on GitHub. List only people who may, and remove a login that should not connect.
- **A held job exposes what the job can reach.** The services are open to the allowed logins, and the job still has its secrets, its network and its files, which a service may expose. Hold only runs that you are willing to open.
- **Do not use `allow` or `hold` in workflows that run pull requests from forks.** [Limits](limits.md#holding-a-run) says why. Keep them to branches and pull requests of the repository.
- **The tunnel's time is the tunnel's.** A free Pinggy tunnel closes after 60 minutes, whatever the hold says.
- **Only `ssh-ed25519` and `ssh-rsa` keys work.** An RSA key needs at least 2048 bits. ECDSA keys and hardware keys, such as `sk-ssh-ed25519@openssh.com`, are not supported yet.

[Troubleshooting](troubleshooting.md#connect) lists the messages of the command.
