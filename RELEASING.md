# Releasing

This document is provisional until release automation exists, and nothing here authorizes publishing.

## Process

- Keep the version in `package.json`, the lockfile and the `## <version> (Next)` heading of the changelog the same.
- Validate with `npm run lint`, `npm test` and `npm run build`, and install the exact archive that `npm pack` makes into an empty consumer.
- Publish only the validated archive, through the release workflow once it exists, and never by hand.
- After a release, check the version and its provenance on npm, the tag on the release commit, the GitHub release and the next development commit.
