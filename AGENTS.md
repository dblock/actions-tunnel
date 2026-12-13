# Working on actions-tunnel

Read [CONTRIBUTING](CONTRIBUTING.md) and [DESIGN](DESIGN.md) before changing anything.

actions-tunnel lets the jobs of one GitHub Actions workflow run share a few TCP services through a gated, TLS-encrypted public tunnel, with no account and no secrets. It is a TypeScript package, `actions-tunnel`, and two actions, `host` and `join`, that wrap it. It is not a VPN: no UDP, no IP routing, no DNS names, no access rules, and nothing that outlives a run.

## Layout

- `src` holds the code, and `src/index.ts` is the public entry point of the package. `channel.ts` has `hostChannel` and `joinChannel`, `gate.ts` the gate and the passage, `certificate.ts`, `key.ts` and `oidc.ts` how jobs prove themselves, `endpoint.ts` and `artifacts.ts` the published endpoint, and `tunnels` the tunnel kinds.
- `test` holds the Vitest tests, one file per source file or behavior. `test/helpers/service.ts` is the small TCP service that the tests put behind a gate.
- `.github/workflows` holds the Test, Lint and Package workflows, in title case, each in a file of its own.

## Invariants

- Nothing that identifies a job to the gate, such as a private key, an OIDC token or the contents of the Actions cache entry, is ever logged or published. Hide secrets with `core.setSecret`, one call per line for a multi-line value.
- The tunnel's operator sees only TLS. Workers pin the host's per-run certificate and accept no other, whatever the tunnel's host is called.
- The gate admits only the jobs of the same run. A change to the handshake that an older gate or passage cannot follow raises the version in the gate's greeting and says so in the documentation.
- The library holds no code that belongs to a user of it, such as a queue.
- Dependencies are the latest stable releases, pinned exactly in `package.json`, and the types follow the oldest supported Node.js. A lower version needs a documented compatibility reason.

## Commands

- `npm ci`, `npm test`, `npm run lint`, `npm run build` and `npm run format`, as in CONTRIBUTING. Run the first three before every commit.
- `npm test` prints coverage. Keep it close to 100% for `src`.

## Process

- Topic branches `<github login>/<topic>` and small stacked pull requests, one coherent commit each, rebase merges only, as CONTRIBUTING says. Do not merge, publish, tag or release without being asked.
- Update the documentation and the changelog in the pull request that changes behavior. Markdown has one source line per paragraph and title-case headings, and the spelling vocabulary lives in `.spellcheck.txt`.
- GitHub Actions workflows are named Test, Lint and Package. Use one `matrix.entry` array of explicit combinations written as inline mappings, such as `- { node: '24' }`, and no `include` or `exclude`.
