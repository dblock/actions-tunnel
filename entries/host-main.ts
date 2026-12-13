import { fileURLToPath } from 'node:url';
import { hostMain } from '../src/actions/host.ts';
import { run } from '../src/actions/run.ts';

await run(() => hostMain(fileURLToPath(new URL('./serve.mjs', import.meta.url))));
