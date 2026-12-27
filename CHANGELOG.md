# Changelog

## 0.3.0 (Next)

- [#34](https://github.com/dblock/actions-tunnel/pull/34): Reported the key, authentication, connection and tunnel events with one `onEvent` option, which replaces `onConnection`, and the key that signs with a line of `connect` - [@dblock](https://github.com/dblock).
- [#37](https://github.com/dblock/actions-tunnel/pull/37): Added a concurrency group to the release workflow - [@dblock](https://github.com/dblock).
- [#40](https://github.com/dblock/actions-tunnel/pull/40): Pinned GitHub Actions to commit SHAs, and set up Dependabot to update npm-package-release and its release workflow in one pull request - [@dblock](https://github.com/dblock).
- Your contribution here.

## 0.2.0 (2026/12/13)

- [#27](https://github.com/dblock/actions-tunnel/pull/27): Made the release test independent of the real changelog, so that the release can run the tests after it opens the next version - [@dblock](https://github.com/dblock).
- [#28](https://github.com/dblock/actions-tunnel/pull/28): Added an npm badge to the README - [@dblock](https://github.com/dblock).
- [#29](https://github.com/dblock/actions-tunnel/pull/29): Pinned the actions in the documentation to the commit of the latest release, and made the release update the pins - [@dblock](https://github.com/dblock).
- [#31](https://github.com/dblock/actions-tunnel/pull/31): Used the agent that the ssh configuration names with IdentityAgent when SSH_AUTH_SOCK holds no ssh-ed25519 key - [@dblock](https://github.com/dblock).
- [#32](https://github.com/dblock/actions-tunnel/pull/32): Accepted RSA keys, and made `--key` take a key file or the name or fingerprint of an ssh-agent key. Breaking: `--match` is gone, so use `--key` - [@dblock](https://github.com/dblock).

## 0.1.0 (2026/12/13)

- [#2](https://github.com/dblock/actions-tunnel/pull/2): Extracted the channel and the tunnels from bored-ci - [@dblock](https://github.com/dblock).
- [#4](https://github.com/dblock/actions-tunnel/pull/4): Served several named services behind one gate, which raises the handshake version to 3 - [@dblock](https://github.com/dblock).
- [#5](https://github.com/dblock/actions-tunnel/pull/5): Added the lifecycle of a channel that outlives the step that opens it - [@dblock](https://github.com/dblock).
- [#6](https://github.com/dblock/actions-tunnel/pull/6): Added the host and join actions - [@dblock](https://github.com/dblock).
- [#7](https://github.com/dblock/actions-tunnel/pull/7): Added release automation with npm-package-release - [@dblock](https://github.com/dblock).
- [#8](https://github.com/dblock/actions-tunnel/pull/8): Built the package when it is installed from Git - [@dblock](https://github.com/dblock).
- [#9](https://github.com/dblock/actions-tunnel/pull/9): Added benchmarks - [@dblock](https://github.com/dblock).
- [#10](https://github.com/dblock/actions-tunnel/pull/10): Improved the handshake over TLS by reusing the TLS settings of a passage - [@dblock](https://github.com/dblock).
- [#11](https://github.com/dblock/actions-tunnel/pull/11): Tested the action entry points in the test process - [@dblock](https://github.com/dblock).
- [#12](https://github.com/dblock/actions-tunnel/pull/12): Added the logo - [@dblock](https://github.com/dblock).
- [#13](https://github.com/dblock/actions-tunnel/pull/13): Built the actions once in CI jobs that do not need the compiled package - [@dblock](https://github.com/dblock).
- [#14](https://github.com/dblock/actions-tunnel/pull/14): Added demos for a socket, Valkey, MongoDB and two services - [@dblock](https://github.com/dblock).
- [#15](https://github.com/dblock/actions-tunnel/pull/15): Reviewed the documentation for end users - [@dblock](https://github.com/dblock).
- [#16](https://github.com/dblock/actions-tunnel/pull/16): Added the allow input, which lets GitHub logins connect from outside the run with an ssh key - [@dblock](https://github.com/dblock).
- [#17](https://github.com/dblock/actions-tunnel/pull/17): Added the hold input, which keeps the host's services open after the job's steps - [@dblock](https://github.com/dblock).
- [#18](https://github.com/dblock/actions-tunnel/pull/18): Added `npx actions-tunnel connect`, which makes a machine outside the run one more worker, and ends a hold when nobody has been connected for 2 minutes - [@dblock](https://github.com/dblock).
- [#19](https://github.com/dblock/actions-tunnel/pull/19): Shortened the default timeouts of the host to 15 minutes and of join to 5 minutes - [@dblock](https://github.com/dblock).
- [#20](https://github.com/dblock/actions-tunnel/pull/20): Reworded the tagline to "Securely share TCP services between the jobs of one GitHub Actions workflow run, with no secrets or account" - [@dblock](https://github.com/dblock).
- [#21](https://github.com/dblock/actions-tunnel/pull/21): Renamed the join action to work - [@dblock](https://github.com/dblock).
- [#22](https://github.com/dblock/actions-tunnel/pull/22): Added a diagram to the README, and mentioned Pinggy and bored-ci there - [@dblock](https://github.com/dblock).
- [#23](https://github.com/dblock/actions-tunnel/pull/23): Added a script that records a demo video of a real run - [@dblock](https://github.com/dblock).
- [#24](https://github.com/dblock/actions-tunnel/pull/24): Shortened the timeouts of the demos, the Test workflow and the actions, so that a late runner does not hold the queue - [@dblock](https://github.com/dblock).
- [#25](https://github.com/dblock/actions-tunnel/pull/25): Made the demos run only on demand, so that they no longer hold the queue of every pull request - [@dblock](https://github.com/dblock).
- [#26](https://github.com/dblock/actions-tunnel/pull/26): Added a root action, so that the host action can be listed in the GitHub Marketplace - [@dblock](https://github.com/dblock).
