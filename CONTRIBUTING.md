# Contributing

Contributions are welcome. Read [DESIGN](DESIGN.md) first, since it says what the project does and does not do.

## Setup and Validation

Install Node.js 24 or later, then run these from the checkout.

- `npm ci` installs the dependencies from the lockfile.
- `npm test` runs the unit tests with coverage, which prints per-file line and branch numbers and writes `coverage/lcov.info`.
- `npm run lint` checks types, code style, formatting, and the Markdown documentation, including title-case headings, one line per paragraph, links, spelling and unreachable pages.
- `bundle exec rubocop .github/workflows` checks the workflows with [rubocop-github-actions](https://github.com/dblock/rubocop-github-actions): permissions, concurrency, structure, and title-case names. Run `bundle install` first. The Lint workflow runs it next to actionlint.
- `npm run build` compiles the package to `dist` and bundles the actions. `npm run build:actions` only bundles the actions, which is all that the real-action jobs and actionlint need.
- `npm ci` and `npm install` also compile the package to `dist`, through the `prepare` script, so that another project can depend on a Git commit, such as `github:dblock/actions-tunnel#<sha>`.
- `npm run package:check` installs the packed archive into an empty consumer, imports it and runs the installed command with `--help`, as the Package workflow and the release do. It uses the archive in `PACKAGE_ARCHIVE`, and packs one when it is unset.
- `npm run format` fixes what the formatters can.
- `npm run logo` draws [`assets/logo.svg`](assets/logo.svg) from [`scripts/logo.ts`](scripts/logo.ts). Run it after changing the script, since a test fails when the two differ.
- `docs/media/demo/build.sh <run-id>` records the demo video of a real run, as [its README](docs/media/demo/README.md) says.

Before every commit and push:

- Run `npm run lint`, `npm test` and `npm run build`, and fix failures rather than pushing unverified changes.
- Run `npm run package:check` too when you change the package or its public entry points. The Package workflow does the same.

Spelling uses reviewed vocabulary in `.spellcheck.txt`:

- Add a word only after checking that the text is not a typo.
- Keep the file sorted, and do not exclude files to silence the check.

The Markdown in `README.md` and `docs` is checked beyond style: `test/docs-examples.test.ts` parses every `yaml` block and checks that the actions and inputs it uses exist in this repository. [Actions](docs/actions.md) must list every input and output of `host/action.yml` and `work/action.yml`, and [Connect](docs/connect.md) describes the command that the package installs.

## Tests

Tests live in `test` and run with [Vitest](https://vitest.dev).

- Add focused behavior tests for every feature and fix, including errors and edge cases.
- Prefer real sockets, real processes and real TLS to mocks, and use `example.com` addresses in fixtures.
- Keep coverage of `src` close to 100%, except for defensive fallbacks. Inspect both line and branch coverage, and report what stays uncovered and why.
- Do not add trivial assertions to raise a number.

- The tests in `test/entries` run the real entry points of the host and work actions, the scripts in `src/entries` that `build.mjs` bundles, in the test process, against real TCP services and the real gate. Only what GitHub and the tunnel services provide is a stand-in, in `test/helpers/actions.ts`: the inputs, logs, outputs, secrets and saved state of each job (`@actions/core`), the run's artifacts and cache in memory, the OIDC token service, and the tunnel, whose public address is the local port.
- Each entry exports a `finished` promise that settles when its step is done, which the tests wait for, and coverage of `src` includes the entries. The detached `serve` entries run in the test process too, since a real tunnel is not available, with a small real process that stands for their pid and their output in the log file that the steps replay.

## Demos

The `Demo Socket`, `Demo Valkey`, `Demo MongoDB` and `Demo Services` workflows run the `host` and `work` actions of the checkout through the public tunnels, with one worker on each of Linux, macOS and Windows. They run only on demand, from the Actions tab or with `gh workflow run "Demo Socket" --ref <branch>`, so run the ones that your change affects and say which in the pull request.

- Their scripts are plain Node.js modules in `demo`, which `npm run lint` checks, and `test/demo` tests their helpers.
- Each demo fails unless the three workers see each other's writes to the shared service.
- The MongoDB driver that two demos use is installed with `npm ci` in `demo/mongodb`, not by the root `npm ci`.

[Demos](docs/demos.md) says what each demo shows and how to run a script on your machine against a local service.

## Benchmarks

The benchmarks live in `bench` and run with the benchmark mode of Vitest, which runs on [tinybench](https://github.com/tinylibs/tinybench). They measure certificate creation, the endpoint, the handshake of a client through a passage and a gate on loopback, the throughput of 64 KiB, 1 MiB and 16 MiB payloads, many concurrent connections and the routing among several services, each with TLS on and off and with the three kinds of auth where they matter. Each benchmark checks that it gets the expected result before it is timed, such as an echo that equals the payload, and the inputs are seeded, so that runs compare.

- `npm run bench` runs the full profile, which takes a minute and a half on macOS, and about 25 seconds elsewhere.
- `npm run bench:quick` runs each benchmark a few times, to check that they work and to get a rough table.

To compare a change, run `npm run bench` on the base and on the change, on the same idle machine, alternating a few times, and quote the medians and the Node.js version and the CPU in the pull request. Add or change a benchmark when you change what it measures.

macOS keeps closed connections for half a minute and has ports for about 16,000 of them, so the benchmark of 500 concurrent connections waits half a minute before it starts, and it can fail with `EADDRNOTAVAIL` when something else just used the ports. Run it again after a minute.

The `Benchmarks` workflow runs the quick profile once and writes the table to the job summary. It does not fail on slower numbers, since shared runners vary too much. It runs only on demand, from the Actions tab or with `gh workflow run benchmarks.yml --ref <branch>`, not on pushes or pull requests.

## Pull Requests

- Work on a topic branch named `<github login>/<topic>`, such as `dblock/implementation`. Never push to `master`, which its ruleset protects.
- Split larger work into small, focused pull requests and stack them: the bottom one targets `master`, and each higher one branches from and targets the one below. Register a stack with the `gh stack` extension, as in `gh stack link --base master <bottom> ... <top>`, and verify it with `gh api repos/dblock/actions-tunnel/pulls/<number> --jq .stack`.
- Keep each pull request to one coherent commit of its own, and describe only its own changes and the validation that you ran.
- Merge with a rebase merge only. The repository does not allow squash or merge commits.
- Amend and force-push your own branch with `git push --force-with-lease=refs/heads/<branch>:<sha>`, using the sha that you recorded after fetching. Never use a plain `--force`, and never rewrite the work of another contributor.
- After a merge, fetch with pruning, delete the merged local branch, and remove any worktree that you made for it.
- Add a changelog entry for each feature, improvement and fix, as `- [#123](https://github.com/dblock/actions-tunnel/pull/123): Description - [@author](https://github.com/author).` above the `Your contribution here.` line. Find the number by looking at the latest issue or pull request, and check it after you open the pull request.
- Update the documentation that your change affects, in the same pull request: the README for a first use, and a page in `docs` for options, errors and limits. [Troubleshooting](docs/troubleshooting.md) quotes error messages, so change it when you change one.
- Write short, plain sentences in the changelog, comments, documentation and descriptions. Messages and errors are full sentences that end with a period.
- Say in an AI-assisted commit and pull request that an AI helped, and add the co-author trailer that your tool uses.
- Continuous integration runs the Test, Lint and Package workflows. Wait for them and fix failures.
- Keep CI steps to one command each, with the choice of commands in the npm scripts. Jobs that do not use `dist` install with `npm ci --ignore-scripts`, which skips the `prepare` compile, and jobs that run the actions build them with `npm run build:actions`. Every job installs and builds for itself, because a shared build job would sit in front of the slowest worker and cost more than the build.

Releases follow [RELEASING](RELEASING.md) and are automated with npm-package-release, which `test/release.test.ts` exercises with simulated publication and hosting.

- The release workflow pushes straight to `master`, and the ruleset must allow that. Ordinary development still goes through pull requests, even though writers could push directly.
- Nobody publishes, tags or sets up a trusted publisher without explicit authorization from the maintainer.
