# Contributing

Contributions are welcome. Read [DESIGN](DESIGN.md) first, since it says what the project does and does not do.

## Setup and Validation

Install Node.js 24 or later, then run these from the checkout.

- `npm ci` installs the dependencies from the lockfile.
- `npm test` runs the unit tests with coverage, which prints per-file line and branch numbers and writes `coverage/lcov.info`.
- `npm run lint` checks types, code style, formatting, and the Markdown documentation, including title-case headings, one line per paragraph, links, spelling and unreachable pages.
- `npm run build` compiles the package to `dist` and bundles the actions.
- `npm ci` and `npm install` also compile the package to `dist`, through the `prepare` script, so that another project can depend on a Git commit, such as `github:dblock/actions-tunnel#<sha>`, until a release exists.
- `npm run package:check` installs the packed archive into an empty consumer and imports it, as the Package workflow and the release do. It uses the archive in `PACKAGE_ARCHIVE`, and packs one when it is unset.
- `npm run format` fixes what the formatters can.

Run `npm run lint`, `npm test` and `npm run build` before every commit and push, and fix failures rather than pushing unverified changes. A change to the package or to its public entry points also needs the packed archive installed into an empty consumer and imported, which the Package workflow does with `npm run package:check`.

Spelling uses reviewed vocabulary in `.spellcheck.txt`. Add a word only after checking that the text is not a typo, keep the file sorted, and do not exclude files to silence the check.

## Tests

Tests live in `test` and run with [Vitest](https://vitest.dev). Add focused behavior tests for every feature and fix, including errors and edge cases. Prefer real sockets, real processes and real TLS to mocks, and use `example.com` addresses in fixtures. Aim for coverage close to 100% of the code in `src`, inspect both line and branch coverage, and report what stays uncovered and why. Do not add trivial assertions to raise a number.

## Pull Requests

- Work on a topic branch named `<github login>/<topic>`, such as `dblock/implementation`. Never push to `master`, which its ruleset protects.
- Split larger work into small, focused pull requests and stack them: the bottom one targets `master`, and each higher one branches from and targets the one below. Register a stack with the `gh stack` extension, as in `gh stack link --base master <bottom> ... <top>`, and verify it with `gh api repos/dblock/actions-tunnel/pulls/<number> --jq .stack`.
- Keep each pull request to one coherent commit of its own, and describe only its own changes and the validation that you ran.
- Merge with a rebase merge only. The repository does not allow squash or merge commits.
- Amend and force-push your own branch with `git push --force-with-lease=refs/heads/<branch>:<sha>`, using the sha that you recorded after fetching. Never use a plain `--force`, and never rewrite the work of another contributor.
- After a merge, fetch with pruning, delete the merged local branch, and remove any worktree that you made for it.
- Add a changelog entry for each feature, improvement and fix, as `- [#123](https://github.com/dblock/actions-tunnel/pull/123): Description - [@author](https://github.com/author).` above the `Your contribution here.` line. Find the number by looking at the latest issue or pull request, and check it after you open the pull request.
- Update the documentation that your change affects, in the same pull request.
- Write short, plain sentences in the changelog, comments, documentation and descriptions. Messages and errors are full sentences that end with a period.
- Say in an AI-assisted commit and pull request that an AI helped, and add the co-author trailer that your tool uses.
- Continuous integration runs the Test, Lint and Package workflows. Wait for them and fix failures.

Releases follow [RELEASING](RELEASING.md) and are automated with npm-package-release, which `test/release.test.ts` exercises with simulated publication and hosting. The release workflow pushes straight to `master`, and the ruleset must allow that, so ordinary development still goes through pull requests even though writers could push directly. Nobody publishes, tags or sets up a trusted publisher without explicit authorization from the maintainer.
