// Bundles each action with its dependencies into ES modules that the action runs without installing anything: its main
// step, its post step, and the detached process that serves the channel, in the dist directory of the action.
import { build } from 'esbuild';

for (const action of ['host', 'join']) {
  await build({
    entryPoints: {
      main: `entries/${action}-main.ts`,
      post: `entries/${action}-post.ts`,
      serve: `entries/${action}-serve.ts`,
    },
    outdir: `${action}/dist`,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    // Lets bundled CommonJS dependencies require Node's built-in modules.
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    legalComments: 'none',
    logLevel: 'warning',
  });
}
