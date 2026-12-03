// Point-to-point correspondence between two outlines, for morphing one into the other (the stroke snapping to its
// smoothed outline, a search's afterimages).

// n points equally spaced by arc length along p (x, y pairs).
export function resampleCount(p: ArrayLike<number>, n: number, closed: boolean): Float64Array {
  const m = p.length >> 1;
  const segs = closed ? m : m - 1;
  const len = new Float64Array(segs + 1);
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % m;
    len[i + 1] = len[i] + Math.hypot(p[2 * j] - p[2 * i], p[2 * j + 1] - p[2 * i + 1]);
  }
  const total = len[segs];
  const out = new Float64Array(2 * n);
  let i = 0;
  for (let k = 0; k < n; k++) {
    const s = total > 0 ? (closed ? (k / n) * total : (k / Math.max(1, n - 1)) * total) : 0;
    while (i < segs - 1 && len[i + 1] < s) i++;
    const j = (i + 1) % m;
    const u = len[i + 1] > len[i] ? (s - len[i]) / (len[i + 1] - len[i]) : 0;
    out[2 * k] = p[2 * i] + u * (p[2 * j] - p[2 * i]);
    out[2 * k + 1] = p[2 * i + 1] + u * (p[2 * j + 1] - p[2 * i + 1]);
  }
  return out;
}

// The cyclic shift and direction of loop b (n points) that best matches a (n points), by summed squared distance.
export function alignLoop(a: Float64Array, b: Float64Array): Float64Array {
  const n = a.length >> 1;
  let best = Infinity;
  let shift = 0;
  let dir = 1;
  for (const d of [1, -1]) {
    for (let s = 0; s < n; s++) {
      let e = 0;
      for (let k = 0; k < n && e < best; k++) {
        const j = (((s + d * k) % n) + n) % n;
        e += (a[2 * k] - b[2 * j]) ** 2 + (a[2 * k + 1] - b[2 * j + 1]) ** 2;
      }
      if (e < best) {
        best = e;
        shift = s;
        dir = d;
      }
    }
  }
  const out = new Float64Array(2 * n);
  for (let k = 0; k < n; k++) {
    const j = (((shift + dir * k) % n) + n) % n;
    out[2 * k] = b[2 * j];
    out[2 * k + 1] = b[2 * j + 1];
  }
  return out;
}
