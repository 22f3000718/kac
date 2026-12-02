// Renders the share image public/og.png from a real eigenmode (src/og/render.ts): drums A and B of the GWW pair at
// the same eigenvalue. PNG written with Node's zlib, no image library. Usage: npm run og [-- mode-index]
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const mode = Number(process.argv[2] ?? 7);
const server = await createServer({ root, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom' });
try {
  const { renderOg } = await server.ssrLoadModule('/src/og/render.ts');
  const { rgba, width, height, lambdas } = renderOg(mode);
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) for (let k = 0; k < 3; k++) raw[y * (width * 3 + 1) + 1 + 3 * x + k] = rgba[4 * (y * width + x) + k];
  }
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
  mkdirSync(new URL('../public', import.meta.url), { recursive: true });
  writeFileSync(new URL('../public/og.png', import.meta.url), png);
  console.log(`public/og.png: ${width} x ${height}, ${(png.length / 1024).toFixed(0)} kB; mode ${mode + 1}, lambda A ${lambdas[0].toFixed(6)}, B ${lambdas[1].toFixed(6)}`);
} finally {
  await server.close();
}
