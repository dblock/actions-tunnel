# Working on actions-tunnel

Read [CONTRIBUTING](CONTRIBUTING.md) and [DESIGN](DESIGN.md) before changing anything.

actions-tunnel lets the jobs of one GitHub Actions workflow run securely share TCP services through a gated, TLS-encrypted public tunnel, with no secrets or account. It is a TypeScript package, `actions-tunnel`, and two actions, `host` and `work`, that wrap it. It is not a VPN: no UDP, no IP routing, no DNS names, no access rules, and nothing that outlives a run.

## Layout

- `src` holds the code, and `src/index.ts` is the public entry point of the package:
  - `channel.ts` has `hostChannel` and `joinChannel`, and `gate.ts` the gate and the passage.
  - `certificate.ts`, `key.ts` and `oidc.ts` are how jobs prove themselves, and `ssh.ts` and `ssh-answer.ts` how a person outside the run does, with an ssh key from GitHub.
  - `endpoint.ts` and `artifacts.ts` hold the published endpoint, and `tunnels` the tunnel kinds.
  - `detached.ts`, `host.ts` and `join.ts` hold the lifecycle of a channel that outlives its step.
  - `cli.ts`, `connect.ts`, `github.ts` and `zip.ts` are the `actions-tunnel connect` command, and `bin/actions-tunnel.mjs` is its thin entry, which `package.json` names in `bin` and `files`.
  - `action-inputs.ts` parses the inputs of the actions, and `src/actions` holds what each action's steps do.
  - `src/entries` holds the small scripts that esbuild bundles into `host/dist` and `work/dist`, which are not committed.
- `host` and `work` hold `action.yml` of the two actions, and `build.mjs` makes the bundles. The root `action.yml` is the `host` action for the Marketplace and must stay in step with `host/action.yml`.
- `test` holds the Vitest tests, one file per source file or behavior:
  - `test/entries` runs the real entries of the actions against the stand-ins in `test/helpers/actions.ts`.
  - `test/helpers/service.ts` is the small TCP service that the tests put behind a gate.
  - `test/docs.test.ts` keeps `docs/actions.md` in step with the two `action.yml` files, and `test/docs-examples.test.ts` checks the workflow examples in the Markdown.
- `bench` holds the benchmarks, which the tests, the coverage and the package leave out, and `benchmarks.yml` runs them on demand.
- `demo` holds the scripts of the four `Demo` workflows, in plain Node.js ESM:
  - The demos run the real actions through the public tunnels, and run only on demand.
  - `demo/mongodb` has its own `package.json` and lockfile, which the root `npm ci` does not install and the package leaves out.
  - `test/demo` tests the helpers.
- `scripts/logo.ts` draws `assets/logo.svg`, the logo, which is its only source. Run `npm run logo` after changing it, since `test/logo.test.ts` fails when the two differ.
- `npr.config.js` configures the release, `scripts/package-check.mjs` installs the packed archive into a consumer, and `test/release.test.ts` runs the real release with simulated publication.
- `.github/workflows` holds the Test, Lint, Package, Release and Benchmarks workflows, in title case, each in a file of its own, and the four `Demo` workflows.

## Documentation

README is for a first use: what the project does, installation, the smallest working workflow, and links. Everything else has a page of its own in `docs/`, and README links every page:

- `docs/actions.md` has the inputs, outputs, requirements and confusable options of the actions. Keep it in step with `host/action.yml` and `work/action.yml`, which a test checks.
- `docs/library.md` has the library example and the exported API, so update it when `src/index.ts` changes.
- `docs/limits.md` has what the project is not and its limits, and `docs/tailscale.md` compares it with the Tailscale action.
- `docs/troubleshooting.md` quotes the real error messages. Change it in the pull request that changes a message.
- `docs/channel.md` and `docs/security.md` describe the interface, the compatibility rules and the gate, `docs/connect.md` the command that connects from outside the run, and `docs/demos.md` the demos.
- `DESIGN.md` keeps the current design and its rationale, and links to these pages for what users see.
- Every `yaml` block in `README.md` and `docs` must parse, and its `uses:` and `with:` must name real actions and inputs of this repository, which `test/docs-examples.test.ts` checks. The pins of `host@v0` and `work@v0` stay as they are, since the release moves the tag.

## Invariants

- Nothing that identifies a job to the gate, such as a private key, an OIDC token or the contents of the Actions cache entry, is ever logged or published. Hide secrets with `core.setSecret`, one call per line for a multi-line value.
- The tunnel's operator sees only TLS. Workers pin the host's per-run certificate and accept no other, whatever the tunnel's host is called.
- The gate admits only the jobs of the same run. A change to the handshake that an older gate or passage cannot follow raises the version in the gate's greeting and says so in the documentation.
- The actions never print the key, a token or the certificate's private key, and hide each line of one with `core.setSecret`. The detached process writes its output to a file that the steps print, with secrets hidden.
- The post step of `host` is where the host waits for its workers and then holds its services open for the `hold` minutes, which are at most 60 and not above `timeout`, and the post step of `work` leaves the marker that the host counts, even when the worker failed. Keep `action.yml` and `docs/actions.md` in step, which a test checks.
- An ssh answer is checked before the gate looks for the service, and every refusal of one says the same to the client. It is signed in the namespace `actions-tunnel`, over the challenge, the service and the fingerprint of the gate's certificate, so a signature is good for one connection only. The gate verifies it in Node.js and never needs `ssh-keygen`.
- The GitHub token of `connect` goes to GitHub's API alone, never to the redirect that serves the artifact and never to the gate or the tunnel, which see only signatures. The command signs only for the services that the host published.
- The library holds no code that belongs to a user of it, such as a queue.
- Dependencies are the latest stable releases, pinned exactly in `package.json`, and the types follow the oldest supported Node.js. A lower version needs a documented compatibility reason.

## Commands

- `npm ci` installs the dependencies, and `npm run format` fixes what the formatters can.
- `npm test` runs the tests with coverage, which it prints. Keep it close to 100% for `src`.
- `npm run lint` checks types, code style, formatting and the Markdown, including the workflow examples in it.
- `npm run build` compiles the package to `dist` and bundles the actions, and `npm run build:actions` bundles the actions alone.
- `docs/media/demo/build.sh <run-id>` records the demo video from a real run of a `Demo` workflow, and `docs/media/demo/README.md` says what it needs. The video is never committed.
- `npm run package:check` installs the packed archive into an empty consumer, imports it, and runs the installed command with `--help`. Run it when the package or its public entry points change.
- Run `npm run lint`, `npm test` and `npm run build` before every commit.
- `npm run bench` and `npm run bench:quick` run the benchmarks in `bench`. Keep them working when `src` changes, and run `npm run bench:quick` after a change to the gate, the passage, the certificate or the endpoint.
- A change that claims to make something faster reports the measured medians from `npm run bench` before and after, with the Node.js version and the CPU.

## Process

- Work on topic branches named `<github login>/<topic>`, in small stacked pull requests of one coherent commit each. Merge with rebase merges only. Never push to `master`.
- Do not merge, publish, tag or release without being asked.
- Release automation is npm-package-release, pinned exactly to the version of the workflow in `release.yml`. Dependabot updates them together in one pull request.
  - The tag has the `host/dist`, `work/dist` and `dist` bundles, and `master` never does.
  - Releasing, publishing, tagging, and removing the `pull_request` rule that the release needs, need authorization from the maintainer, as RELEASING says. Ordinary development still goes through pull requests.
- The documentation pins the actions to the full commit of the latest release, with a comment that names it. The release rewrites these pins with `scripts/pin-actions.mjs`, so do not change them by hand, and write new examples with the same form.
- Update the documentation and the changelog in the pull request that changes behavior. Markdown has one source line per paragraph and title-case headings, and the spelling vocabulary lives in `.spellcheck.txt`, which stays sorted.
- GitHub Actions workflows are named Test, Lint, Package, Release, Benchmarks and the four `Demo` workflows, and Benchmarks and the demos run only on demand.
- In workflows, use one `matrix.entry` array of explicit combinations written as inline mappings, such as `- { node: '24' }`, and no `include` or `exclude`.
- Keep CI simple and the checks whole: every runtime floor, operating system, auth mode and scenario stays.
  - Jobs that do not need `dist` install with `npm ci --ignore-scripts` and bundle the actions with `npm run build:actions`.
  - The Test workflow ends with its slowest worker, the Windows one, so measure that job before adding steps to it.
