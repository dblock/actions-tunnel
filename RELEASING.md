# Releasing

Releases use [npm-package-release](https://github.com/dblock/npm-package-release), configured in [`npr.config.js`](npr.config.js). One version releases the `host` and `work` actions, as a GitHub release, and the `actions-tunnel` npm package. Workflows use the actions through a major version tag, such as `dblock/actions-tunnel/host@v0`, which points at the latest release. Only the maintainer releases, and nothing in this document authorizes publishing, tagging, or changing the settings of the repository.

## The Release

`master` holds only source. A release commits the dated changelog and version as `Prepare release 0.1.0` on `master`, then builds, commits the bundles on top as `Build release 0.1.0`, and tags that commit `v0.1.0`. It packs the npm package from that build commit, and publishes it with npm Trusted Publishing. It moves `v0` to the same commit, attaches the zip of the actions and the npm package to the GitHub release, and commits `Prepare next development iteration, 0.1.1` on `master`.

- Keep the version in `package.json`, the lockfile and the `## <version> (Next)` heading of the changelog the same. The workflow updates all three, so check them before you dispatch it.
- Validation runs `npm test` and `npm run lint`, and then installs the exact archive that will be published into an empty consumer with `npm run package:check`, which imports the package. The archive is passed in `PACKAGE_ARCHIVE`. Without it, the script packs a fresh one with `npm pack`. It takes the only archive in an empty directory, so it does not depend on the shape of `npm pack --json`, which is an array in npm 11 and an object keyed by package name in npm 12. The action zip is checked for its bundles. A failed validation publishes nothing.
- The workflow publishes through npm Trusted Publishing. It needs no npm token, and nobody publishes by hand.
- The release is the exact validated archive. The registry tarball, the GitHub release asset and the retained artifact have the same checksums.

## The Bundles

The bundles of the actions, `host/dist` and `work/dist`, are built by `npm run build` and are ignored by Git, so `master` never has them. `uses: dblock/actions-tunnel/host@<commit>` runs `dist/main.mjs`, `dist/post.mjs` and `dist/serve.mjs` from the tag, so the tag must have them. The `GitHubAction` project in `npr.config.js` builds them, and adds `host/dist`, `work/dist` and `dist` to the build commit, which is the only parent of the release commit. The tag `v0.1.0` and the floating tag `v0` point at the build commit and never at a commit without the bundles. `dist` is added too, because the npm package is packed from the build commit without running the build. The build commit is never on `master`.

The documentation pins the actions to the commit of the latest release, as GitHub advises, with a comment that names it: `dblock/actions-tunnel/host@<commit> # v0.1.0`. The commit is the build commit of the tag, which is not on `master`, so it is known only after the build. The `pin-actions` hook in `npr.config.js` runs after the `next` step, finds the commit with `git rev-parse v<version>^{commit}`, and rewrites the pins in `README.md` and `docs/*.md` in the commit that opens the next version. So `master` documents the release that was just made, and the documentation inside a release tag pins the one before it. The floating tag `v0` still moves with each 0.x release, for those who use it. `scripts/pin-actions.mjs` does the rewriting, and `test/pin-actions.test.ts` and `test/release.test.ts` check it.

## The Marketplace

The GitHub Marketplace lists one action for each repository, and it reads the `action.yml` at the root of the repository. The root `action.yml` is the `host` action with `main` and `post` pointing at `host/dist`, so `dblock/actions-tunnel` and `dblock/actions-tunnel/host` run the same bundles. The `work` action is used by its path and has no listing. `test/root-action.test.ts` keeps the root manifest in step with `host/action.yml`. A release is listed when its GitHub release is published with the option to publish it to the Marketplace, which needs the Marketplace Developer Agreement accepted by the owner and is not done by the workflow, so it needs the maintainer.

## First Release

npm configures a trusted publisher only for an existing package, so the maintainer reserves the name with a deprecated `0.0.0` placeholder and trusts the workflow. Keep the checked-in version at the unpublished `0.1.0`, which the workflow publishes. In their own terminal, because npm needs browser two-factor authentication:

```sh
npm exec --offline -- npr bootstrap --dry-run
npm login --registry=https://registry.npmjs.org
npm exec --offline -- npr bootstrap
npm trust list
```

Check that `npm trust list` shows `dblock/actions-tunnel`, the workflow `release.yml`, the environment `release`, and direct publication, not stage-only. A new trusted publisher expires unless it publishes within two days, so dispatch the first release promptly after. If npm was still processing the placeholder, it may have no deprecation notice. Deprecating `0.0.0` after the first release is optional.

The workflow pushes release commits, tags and the next development commit directly to `master`. That needs the maintainer to authorize removing the `pull_request` rule from the branch ruleset, and to keep the rules against force pushes and deletion with no bypass actors. Removing the rule lets every writer push directly to `master`, not only the workflow. Ordinary development still goes through pull requests. The `release` environment is created by the first run, and can be limited to `master`. Each dispatch needs authorization from the maintainer too.

## Making a Release

1. Check that CI passes on `master` and that [CHANGELOG](CHANGELOG.md) lists the changes under `## 0.1.0 (Next)`.
2. With authorization from the maintainer, dispatch the `Release` workflow from `master`. Pass `version` to release another version.

   ```sh
   gh workflow run release.yml
   ```

3. A dispatch does not confirm publication. Check the workflow run, the version and its provenance on npm, and the checksums of the registry tarball, the GitHub release asset and the retained artifact. Check that the tag `v0.1.0` and `v0` point at the build commit with the bundles, that the GitHub release has the zip and the package, and that `master` has a `## 0.1.1 (Next)` section.

   ```sh
   gh release view v0.1.0
   git ls-remote --tags origin v0 v0.1.0
   npm view actions-tunnel@0.1.0 version dist.integrity dist.shasum
   ```

If a release fails partway, inspect the retained artifacts, the registry and the remote refs before you run it again. It reuses what it already pushed and never moves a release tag.

## Testing the Release

`test/release.test.ts` runs the real workflow from `npr.config.js` with the testing services of npm-package-release: simulated publication and hosting, and a local Git remote. It checks the dated changelog, the tag, the next development commit, the bundles on the tag and not on `master`, the documentation pins, and the byte-identical archives. It stands in for the build and the package's dependencies, so it needs no network. The Package workflow runs `npm run package:check` with the npm versions that the release uses.
