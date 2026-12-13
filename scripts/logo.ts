// Draws the actions-tunnel logo: one service, shown as a database inside a tunnel, that three jobs reach over a shared
// line. Writes assets/logo.svg, or with --check, fails when the committed file differs from what this script draws.
import { readFileSync, writeFileSync } from 'node:fs';

const colors = { tile: '#e8eefc', border: '#b6c8f5', line: '#1f4fd8', service: '#ff7a00', job: '#3b82f6' };

const line = (d: string) =>
  `  <path d="${d}" stroke="${colors.line}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`;

// The tunnel is one path, an arch with its opening cut out, so that no edge shows through the opening.
const tunnel = `  <path d="M44 134 V96 A66 66 0 0 1 176 96 V134 H154 V96 A44 44 0 0 0 66 96 V134 Z" fill="${colors.line}"/>`;

// The database is a flat orange cylinder with one stripe, as an ellipse on a body.
const database = `  <path d="M86 78 V104 A24 9.1 0 0 0 134 104 V78" fill="${colors.service}"/>
  <ellipse cx="110" cy="78" rx="24" ry="9.1" fill="${colors.service}"/>
  <path d="M86 91 A24 9.1 0 0 0 134 91" stroke="${colors.tile}" stroke-width="4" fill="none"/>`;

const jobs = [30, 96, 162]
  .map((x) => `  <rect x="${x}" y="160" width="28" height="24" rx="7" fill="${colors.job}"/>`)
  .join('\n');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="220" viewBox="0 0 220 220">
  <title>actions-tunnel</title>
  <rect x="1.5" y="1.5" width="217" height="217" rx="36" fill="${colors.tile}" stroke="${colors.border}" stroke-width="3"/>
${tunnel}
${database}
${line('M110 134 V146')}
${line('M44 146 H176')}
${line('M44 146 V160 M110 146 V160 M176 146 V160')}
${jobs}
</svg>
`;

const path = new URL('../assets/logo.svg', import.meta.url);
if (process.argv.includes('--check')) {
  if (readFileSync(path, 'utf8') !== svg) {
    console.error('assets/logo.svg is out of date; run npm run logo.');
    process.exit(1);
  }
} else {
  writeFileSync(path, svg);
}
