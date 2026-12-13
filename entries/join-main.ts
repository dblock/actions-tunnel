import { fileURLToPath } from 'node:url';
import { joinMain } from '../src/actions/join.ts';
import { run } from '../src/actions/run.ts';

await run(() => joinMain(fileURLToPath(new URL('./serve.mjs', import.meta.url))));
