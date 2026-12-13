// Releases the host and work actions and the actions-tunnel npm package with npm-package-release. Each release tags a
// build commit that adds the bundles on top of the release commit, so the default branch keeps only source, and packs
// the npm package from that build commit. See RELEASING.md.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  GitHubAction,
  HookValidator,
  IntrideaChangelog,
  LifecycleHooks,
  NpmPackage,
  ReleaseWorkflow,
} from 'npm-package-release';
import { pinCheckout } from './scripts/pin-actions.mjs';

const bundles = ['main.mjs', 'post.mjs', 'serve.mjs'];

// Checks the exact archive to publish in a consumer, and the bundles that the action zip carries.
async function validateArtifact({ archive, consumer, run }) {
  if (archive.endsWith('.tgz')) {
    await run('npm', ['run', 'package:check'], { env: { PACKAGE_ARCHIVE: archive } });
    return;
  }
  for (const action of ['host', 'work']) {
    for (const bundle of bundles) {
      if (!existsSync(join(consumer, action, 'dist', bundle))) {
        throw new Error(`The action archive has no ${action}/dist/${bundle}.`);
      }
    }
  }
}

// Pins the actions in the README and the documentation to the build commit of the release tag, in the commit that opens
// the next version, so that the default branch documents the release that was just made. Running it again changes
// nothing, since the tag does not move.
class PinActions {
  id = 'pin-actions';

  async run({ context }) {
    const tag = `v${context.releasedVersion}`;
    const sha = (await context.run('git', ['rev-parse', `${tag}^{commit}`])).trim();
    pinCheckout(context.cwd, sha, context.releasedVersion);
  }
}

/**
 * Creates the release workflow. Tests pass simulated services, and releases use the defaults.
 *
 * @param {object} [services] Replacement services for simulated releases.
 * @returns {ReleaseWorkflow} The configured workflow.
 */
export function createReleaseWorkflow(services = {}) {
  return new ReleaseWorkflow({
    changelog: new IntrideaChangelog(),
    // The action bundles are ignored by Git, so the build commit adds them. The npm package ships dist, which is added
    // for it too, since the package is packed from the build commit without running the build.
    projects: [
      new GitHubAction({
        name: 'actions-tunnel',
        // The root action is the one that the Marketplace lists. It runs the bundles of host.
        actions: ['.', 'host', 'work'],
        output: ['host/dist', 'work/dist', 'dist'],
      }),
      new NpmPackage(),
    ],
    // The floating tag v0 moves with every 0.x release, for those who use it. The documentation pins the commit instead.
    floatingTags: ['major'],
    hooks: new LifecycleHooks().after('next', new PinActions()),
    validator: new HookValidator({ validateArtifact }),
    ...services,
  });
}

export default createReleaseWorkflow();
