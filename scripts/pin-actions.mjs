// Pins the actions of this repository in Markdown to the commit of a release, as GitHub advises, since a tag can be moved.
// The release runs it after it opens the next version, with the build commit of the release tag, which is the only commit
// with the bundles, so that the documentation on the default branch pins the release that was just made.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// An action of this repository, pinned to a tag or to a commit, with the comment that names the release.
export const pinPattern =
  /(dblock\/actions-tunnel(?:\/(?:host|work))?)@(?:[0-9a-f]{40}|v\d+(?:\.\d+)*)(?: # v\d+\.\d+\.\d+)?/g;

/**
 * Pins the actions of this repository in a text to a commit, with a comment that names the release.
 *
 * @param {string} text The Markdown.
 * @param {string} sha The full commit of the release tag.
 * @param {string} version The released version, such as 0.1.0.
 * @returns {string} The text with the pins replaced.
 */
export function pinActions(text, sha, version) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`The commit of the release must be a full SHA, not ${sha}.`);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`The released version must be numeric, not ${version}.`);
  return text.replace(pinPattern, `$1@${sha} # v${version}`);
}

/**
 * Lists the Markdown files that pin the actions: the README and the pages of the documentation.
 *
 * @param {string} root The checkout.
 * @returns {string[]} Paths relative to the checkout.
 */
export function pinnedFiles(root) {
  const pages = readdirSync(join(root, 'docs')).filter((name) => name.endsWith('.md'));
  return ['README.md', ...pages.map((name) => `docs/${name}`)];
}

/**
 * Rewrites the pins in the README and the documentation of a checkout.
 *
 * @param {string} root The checkout.
 * @param {string} sha The full commit of the release tag.
 * @param {string} version The released version.
 * @returns {string[]} The files that changed.
 */
export function pinCheckout(root, sha, version) {
  const changed = [];
  for (const path of pinnedFiles(root)) {
    const before = readFileSync(join(root, path), 'utf8');
    const after = pinActions(before, sha, version);
    if (after !== before) {
      writeFileSync(join(root, path), after);
      changed.push(path);
    }
  }
  return changed;
}
