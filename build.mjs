// Bundles each action with its dependencies into ES modules that the action runs without installing anything: its main
// step, its post step, and the detached process that serves the channel, in the dist directory of the action. The
// entries are in src/entries, where the tests run them and coverage measures them.
import { build } from 'esbuild';

const options = {
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  // Lets bundled CommonJS dependencies require Node's built-in modules.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  legalComments: 'none',
  logLevel: 'warning',
};

for (const action of ['host', 'join']) {
  for (const step of ['main', 'post']) {
    await build({
      ...options,
      entryPoints: [`src/entries/${action}-${step}.ts`],
      outfile: `${action}/dist/${step}.mjs`,
    });
  }
  // The detached process ends once its channel is closed, since nothing else keeps it.
  await build({
    ...options,
    stdin: {
      contents: `import { finished } from './${action}-serve.ts';\nawait finished;\nprocess.exit();\n`,
      resolveDir: 'src/entries',
      sourcefile: `${action}-serve-bundle.ts`,
      loader: 'ts',
    },
    outfile: `${action}/dist/serve.mjs`,
  });
}
