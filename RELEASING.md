# Releasing

This document is provisional until release automation exists, and nothing here authorizes publishing.

## Process

- Keep the version in `package.json`, the lockfile and the `## <version> (Next)` heading of the changelog the same.
- Validate with `npm run lint`, `npm test` and `npm run build`, and install the exact archive that `npm pack` makes into an empty consumer.
- Publish only the validated archive, through the release workflow once it exists, and never by hand.
- After a release, check the version and its provenance on npm, the tag on the release commit, the GitHub release and the next development commit.

## The Actions

The bundles of the `host` and `join` actions, `host/dist` and `join/dist`, are built by `npm run build` and are not committed to the default branch. The release workflow must build them and commit them to the commit that the release tag points at, so that a workflow that uses `dblock/actions-tunnel/host@v0` finds `dist/main.mjs`, `dist/post.mjs` and `dist/serve.mjs`. The tag, and a floating major tag that follows it, never point at a commit without the bundles. The npm package does not ship them. There is no release automation yet.
