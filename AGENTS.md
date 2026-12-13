# Working on actions-tunnel

Read [CONTRIBUTING](CONTRIBUTING.md) and [DESIGN](DESIGN.md) before changing anything.

actions-tunnel lets the jobs of one GitHub Actions workflow run share a few TCP services through a gated, TLS-encrypted public tunnel, with no account and no secrets. It is a TypeScript package, `actions-tunnel`, and two actions, `host` and `join`, that wrap it. It is not a VPN: no UDP, no IP routing, no DNS names, no access rules, and nothing that outlives a run.

## Layout

- `src` holds the code, and `src/index.ts` is the public entry point of the package. `channel.ts` has `hostChannel` and `joinChannel`, `gate.ts` the gate and the passage, `certificate.ts`, `key.ts` and `oidc.ts` how jobs prove themselves, `endpoint.ts` and `artifacts.ts` the published endpoint, and `tunnels` the tunnel kinds. `detached.ts`, `host.ts` and `join.ts` hold the lifecycle of a channel that outlives its step, `action-inputs.ts` parses the inputs of the actions, `src/actions` holds what each action's steps do, and `src/entries` the small scripts that esbuild bundles into `host/dist` and `join/dist`, which are not committed.
- `host` and `join` hold `action.yml` of the two actions. `build.mjs` makes the bundles, and `docs/actions.md` documents every input and output.
- `test` holds the Vitest tests, one file per source file or behavior, and `test/entries` runs the real entries of the actions against the stand-ins in `test/helpers/actions.ts`. `test/helpers/service.ts` is the small TCP service that the tests put behind a gate. `bench` holds the benchmarks, which the tests, the coverage and the package leave out, and `benchmarks.yml` runs them on demand.
- `demo` holds the scripts of the four `Demo` workflows, in plain Node.js ESM, and `docs/demos.md` describes them. The demos run the real actions through the public tunnels on every pull request. `demo/mongodb` has its own `package.json` and lockfile, which the root `npm ci` does not install and the package leaves out, and `test/demo` tests the helpers.
- `scripts/logo.ts` draws `assets/logo.svg`, the logo, which is its only source. Run `npm run logo` after changing it, since `test/logo.test.ts` fails when the two differ.
- `npr.config.js` configures the release, `scripts/package-check.mjs` installs the packed archive into a consumer, and `test/release.test.ts` runs the real release with simulated publication. `.github/workflows` holds the Test, Lint, Package, Release and Benchmarks workflows, in title case, each in a file of its own.

## Invariants

- Nothing that identifies a job to the gate, such as a private key, an OIDC token or the contents of the Actions cache entry, is ever logged or published. Hide secrets with `core.setSecret`, one call per line for a multi-line value.
- The tunnel's operator sees only TLS. Workers pin the host's per-run certificate and accept no other, whatever the tunnel's host is called.
- The gate admits only the jobs of the same run. A change to the handshake that an older gate or passage cannot follow raises the version in the gate's greeting and says so in the documentation.
- The actions never print the key, a token or the certificate's private key, and hide each line of one with `core.setSecret`. The detached process writes its output to a file that the steps print, with secrets hidden.
- The post step of `host` is where the host waits for its workers, and the post step of `join` leaves the marker that the host counts, even when the worker failed. Keep `action.yml` and `docs/actions.md` in step, which a test checks.
- The library holds no code that belongs to a user of it, such as a queue.
- Dependencies are the latest stable releases, pinned exactly in `package.json`, and the types follow the oldest supported Node.js. A lower version needs a documented compatibility reason.

## Commands

- `npm ci`, `npm test`, `npm run lint`, `npm run build`, `npm run package:check` and `npm run format`, as in CONTRIBUTING. Run `npm run lint`, `npm test` and `npm run build` before every commit.
- `npm test` prints coverage. Keep it close to 100% for `src`.
- `npm run bench` and `npm run bench:quick` run the benchmarks in `bench`. Keep them working when `src` changes, and run `npm run bench:quick` after a change to the gate, the passage, the certificate or the endpoint. A change that claims to make something faster reports the measured medians from `npm run bench` before and after, with the Node.js version and the CPU.

## Process

- Topic branches `<github login>/<topic>` and small stacked pull requests, one coherent commit each, rebase merges only, as CONTRIBUTING says. Do not merge, publish, tag or release without being asked.
- Release automation is npm-package-release, pinned exactly together with the tag in `release.yml`. Upgrade both together. The tag has the `host/dist`, `join/dist` and `dist` bundles, and `master` never does. Releasing, publishing and tagging, and removing the `pull_request` rule that the release needs, need authorization from the maintainer, as RELEASING says. Ordinary development still goes through pull requests.
- Update the documentation and the changelog in the pull request that changes behavior. Markdown has one source line per paragraph and title-case headings, and the spelling vocabulary lives in `.spellcheck.txt`.
- GitHub Actions workflows are named Test, Lint, Package, Release, Benchmarks and the four `Demo` workflows, and Benchmarks runs only on demand. Use one `matrix.entry` array of explicit combinations written as inline mappings, such as `- { node: '24' }`, and no `include` or `exclude`.
- Keep CI simple and the checks whole: every runtime floor, operating system, auth mode and scenario stays. Jobs that do not need `dist` install with `npm ci --ignore-scripts` and bundle the actions with `npm run build:actions`. The Test workflow ends with its slowest worker, the Windows one, so measure that job before adding steps to it.
