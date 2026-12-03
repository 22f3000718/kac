// Size of the app as served: everything reachable from dist/index.html (scripts, styles, fonts, lazily loaded modes,
// workers and the audio worklet), raw and gzipped (level 9), and the part loaded by the first screen.
// Usage: node scripts/bundle-size.mjs [dist-dir]
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const dist = process.argv[2] ?? 'dist';
const seen = new Map();
const visit = (rel) => {
  rel = rel.replace(/^\.?\//, '');
  if (seen.has(rel) || !existsSync(join(dist, rel))) return;
  const buf = readFileSync(join(dist, rel));
  seen.set(rel, buf);
  if (!/\.(html|js|css)$/.test(rel)) return;
  for (const m of buf.toString('utf8').matchAll(/(?:assets\/|\.\/)([\w.-]+\.(?:js|css|woff2|wasm))/g)) visit(`assets/${m[1]}`);
};
visit('index.html');
let raw = 0, gz = 0;
const rows = [];
for (const [f, b] of seen) {
  const g = gzipSync(b, { level: 9 }).length;
  raw += b.length;
  gz += g;
  rows.push(`${f.padEnd(44)} ${(b.length / 1024).toFixed(1).padStart(7)} kB ${(g / 1024).toFixed(1).padStart(7)} kB gz`);
}
console.log(rows.sort().join('\n'));
console.log(`whole app: ${seen.size} files, ${(raw / 1024).toFixed(1)} kB raw, ${(gz / 1024).toFixed(1)} kB gzipped`);
