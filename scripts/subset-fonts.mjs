// Subsets the Geist Sans and Geist Mono variable fonts (SIL Open Font License, from the geist package) to the
// characters the app uses, keeping the weight axis, and writes them to src/app/fonts/. Run after changing the text.
// Usage: npm run fonts
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import subsetFont from 'subset-font';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const pkg = dirname(require.resolve('geist/package.json'));
const out = join(root, 'src', 'app', 'fonts');
mkdirSync(out, { recursive: true });

// Printable ASCII, typographic punctuation and the math layer's symbols.
const ascii = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('');
const extra = '±×÷−–—‘’“”…·•→←↑↓≈≤≥≠∞√∑∫∂∇πλΔδσωφθρΩμ²³⁴⁰¹ⁿ₀₁₂₃₄ₙ°′″½¼¾⁄';
const text = ascii + extra;

for (const [name, file] of [
  ['geist-sans.woff2', 'dist/fonts/geist-sans/Geist-Variable.woff2'],
  ['geist-mono.woff2', 'dist/fonts/geist-mono/GeistMono-Variable.woff2'],
]) {
  const src = readFileSync(join(pkg, file));
  const sub = await subsetFont(src, text, { targetFormat: 'woff2', variationAxes: { wght: { min: 100, max: 900 } } });
  writeFileSync(join(out, name), sub);
  console.log(`${name}: ${(src.length / 1024).toFixed(1)} kB -> ${(sub.length / 1024).toFixed(1)} kB`);
}
writeFileSync(join(out, 'OFL.txt'), readFileSync(join(pkg, 'dist/fonts/geist-sans/LICENSE.TXT')));
