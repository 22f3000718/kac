// Share links: a drum's outline in the URL fragment (never sent to any server). The outline is moved to its centroid
// (the sound does not depend on position), quantized to SHARE_STEP world units, and written as zigzag varint deltas in
// base64url, after a version tag. A link opens as a drum only after finishOutline has checked it like a drawing.

export const SHARE_STEP = 1 / 512; // world units (0.35 CSS px at 180 px per unit)
const VERSION = '1';
const MAX_POINTS = 4000;
const MAX_Q = 64 / SHARE_STEP;

export function encodeOutline(p: ArrayLike<number>): string {
  const n = p.length >> 1;
  let cx = 0, cy = 0;
  for (let i = 0; i < n; i++) {
    cx += p[2 * i] / n;
    cy += p[2 * i + 1] / n;
  }
  const bytes: number[] = [];
  const varint = (v: number) => {
    let z = v < 0 ? -2 * v - 1 : 2 * v;
    while (z >= 128) {
      bytes.push((z % 128) | 128);
      z = Math.floor(z / 128);
    }
    bytes.push(z);
  };
  varint(n);
  let px = 0, py = 0;
  for (let i = 0; i < n; i++) {
    const qx = Math.round((p[2 * i] - cx) / SHARE_STEP), qy = Math.round((p[2 * i + 1] - cy) / SHARE_STEP);
    varint(qx - px);
    varint(qy - py);
    px = qx;
    py = qy;
  }
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return `${VERSION}.${btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

// The outline, or null for anything that is not a well-formed link of this version.
export function decodeOutline(code: string): Float64Array | null {
  const m = /^1\.([A-Za-z0-9_-]{4,20000})$/.exec(code);
  if (!m) return null;
  let bin: string;
  try {
    bin = atob(m[1].replace(/-/g, '+').replace(/_/g, '/'));
  } catch {
    return null;
  }
  let at = 0;
  const varint = (): number | null => {
    let z = 0, mul = 1;
    for (let k = 0; k < 6; k++) {
      if (at >= bin.length) return null;
      const b = bin.charCodeAt(at++);
      z += (b & 127) * mul;
      if (b < 128) return z % 2 ? -(z + 1) / 2 : z / 2;
      mul *= 128;
    }
    return null;
  };
  const n = varint();
  if (n === null || n < 3 || n > MAX_POINTS) return null;
  const out = new Float64Array(2 * n);
  let qx = 0, qy = 0;
  for (let i = 0; i < n; i++) {
    const dx = varint(), dy = varint();
    if (dx === null || dy === null) return null;
    qx += dx;
    qy += dy;
    if (Math.abs(qx) > MAX_Q || Math.abs(qy) > MAX_Q) return null;
    out[2 * i] = qx * SHARE_STEP;
    out[2 * i + 1] = qy * SHARE_STEP;
  }
  return at === bin.length ? out : null;
}
