// Launches Vitest with an uppercase drive letter in the cwd and module path. On Windows, d:\ vs D:\
// makes Vitest load two runner instances and every suite fails with "Cannot read properties of undefined".
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const upper = (p) => (process.platform === 'win32' && /^[a-z]:/.test(p) ? p[0].toUpperCase() + p.slice(1) : p);
const cwd = upper(process.cwd());
const bin = upper(fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url)));
const r = spawnSync(process.execPath, [bin, ...process.argv.slice(2)], { cwd, stdio: 'inherit' });
process.exit(r.status ?? 1);
