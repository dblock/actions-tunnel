# Tailscale

[the Tailscale GitHub Action](https://github.com/tailscale/github-action) connects a runner to your tailnet, which is a private network of your own machines. actions-tunnel does something smaller: it lets the jobs of one run reach a few TCP services of each other. They solve different problems, and the choice depends on which one you have.

| Topic                    | actions-tunnel                                                                             | the Tailscale GitHub Action                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| What it connects         | The jobs of one workflow run to services that one of them runs.                            | A runner to a network of your own devices and servers.                                                                             |
| Account                  | None.                                                                                      | A Tailscale account and a tailnet.                                                                                                 |
| Secrets                  | None. Jobs prove themselves with the run's own OIDC tokens, or a key in the Actions cache. | An OAuth client or an auth key, usually kept in the repository's secrets, or a federated identity that GitHub's OIDC token proves. |
| Reaches                  | The services that the host lists, on ports of its runner.                                  | Whatever your access rules allow in the tailnet, including infrastructure outside GitHub.                                          |
| Protocols                | TCP.                                                                                       | TCP, UDP and IP in general.                                                                                                        |
| Pull requests from forks | Work, with `auth: auto` or `key`.                                                          | GitHub gives secrets to no pull request from a fork, so credentials kept in secrets are missing there.                             |
| Access control           | Only the jobs of the run, through the gate.                                                | The access rules of your tailnet.                                                                                                  |
| Lifetime                 | The host job, and about an hour on the free Pinggy tunnel.                                 | The job, whose node is removed when it finishes.                                                                                   |

## When to Use the Tailscale Action

- Jobs need to reach machines that exist outside the run, such as a staging database, a cluster, an internal registry or a device.
- The traffic is UDP, or needs DNS names or several ports of a host that you do not list one by one.
- The workflow already has a tailnet, and its credentials are available to the job.
- You need access rules, or a connection that lasts longer than an hour.

## When to Use actions-tunnel

- The jobs of one run need to share a service that one of them starts, such as a database for the shards of a test suite.
- You have no tailnet, do not want an account, or cannot give a workflow secrets.
- The run is a pull request from a fork.

The two do not exclude each other. actions-tunnel does not replace a VPN, and makes no attempt to be one.
