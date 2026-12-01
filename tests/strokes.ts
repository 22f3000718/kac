import { mulberry32 } from '../src/spectral/rng';

// Synthetic pointer strokes in CSS px (y down), for the drawing pipeline tests.

type Rnd = () => number;

export interface StrokeCase {
  kind: string;
  points: number[];
}

// A hand-drawn closed blob: radius R (1 + sum_k a_k cos(k theta + phi_k)), drawn from a random start angle in either
// direction, with pointer jitter, ending `endGap` px short of the start or overshooting it by `overshoot` radians.
export function blob(rnd: Rnd, cx: number, cy: number, R: number, opts: { wobble?: number; jitter?: number; n?: number; endGap?: number; overshoot?: number; harmonics?: number } = {}): number[] {
  const K = opts.harmonics ?? 4;
  const amps = Array.from({ length: K }, (_, k) => ((opts.wobble ?? 0.25) * (rnd() - 0.5) * 2) / (k + 1));
  const phases = Array.from({ length: K }, () => 2 * Math.PI * rnd());
  const n = opts.n ?? 200;
  const start = 2 * Math.PI * rnd();
  const dir = rnd() < 0.5 ? 1 : -1;
  const sweep = 2 * Math.PI + (opts.overshoot ?? 0);
  const r = (t: number) => R * (1 + amps.reduce((s, a, k) => s + a * Math.cos((k + 2) * t + phases[k]), 0));
  const pts: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = start + (dir * sweep * i) / n;
    const j = opts.jitter ?? 1;
    pts.push(cx + r(t) * Math.cos(t) + j * (rnd() - 0.5), cy + r(t) * Math.sin(t) + j * (rnd() - 0.5));
  }
  if (opts.endGap) {
    // Pull the end back along the stroke until it is endGap px from the start.
    while (pts.length > 4 && Math.hypot(pts[pts.length - 2] - pts[0], pts[pts.length - 1] - pts[1]) < opts.endGap) pts.length -= 2;
  }
  return pts;
}

export function star(rnd: Rnd, cx: number, cy: number, R: number, spikes: number, inner: number, perEdge = 12): number[] {
  const pts: number[] = [];
  const rot = 2 * Math.PI * rnd();
  for (let i = 0; i < 2 * spikes; i++) {
    const a0 = rot + (Math.PI * i) / spikes;
    const a1 = rot + (Math.PI * (i + 1)) / spikes;
    const r0 = i % 2 === 0 ? R : R * inner;
    const r1 = i % 2 === 0 ? R * inner : R;
    for (let k = 0; k < perEdge; k++) {
      const u = k / perEdge;
      pts.push(cx + (1 - u) * r0 * Math.cos(a0) + u * r1 * Math.cos(a1), cy + (1 - u) * r0 * Math.sin(a0) + u * r1 * Math.sin(a1));
    }
  }
  pts.push(pts[0], pts[1]);
  return pts;
}

export function polyline(corners: number[], perEdge: number, closed: boolean): number[] {
  const pts: number[] = [];
  const n = corners.length / 2;
  const m = closed ? n : n - 1;
  for (let i = 0; i < m; i++) {
    const j = (i + 1) % n;
    for (let k = 0; k < perEdge; k++) {
      const u = k / perEdge;
      pts.push(corners[2 * i] + u * (corners[2 * j] - corners[2 * i]), corners[2 * i + 1] + u * (corners[2 * j + 1] - corners[2 * i + 1]));
    }
  }
  pts.push(closed ? corners[0] : corners[2 * n - 2], closed ? corners[1] : corners[2 * n - 1]);
  return pts;
}

// Two blobs joined by a neck of the given width.
export function dumbbell(cx: number, cy: number, R: number, gap: number, neck: number, n = 240): number[] {
  const pts: number[] = [];
  const half = neck / 2;
  const a = Math.asin(Math.min(0.99, half / R));
  const left = cx - gap / 2 - R * Math.cos(a);
  const right = cx + gap / 2 + R * Math.cos(a);
  for (let i = 0; i <= n; i++) {
    const t = a + ((2 * Math.PI - 2 * a) * i) / n;
    pts.push(right + R * Math.cos(Math.PI + t), cy + R * Math.sin(Math.PI + t));
  }
  for (let i = 0; i <= n; i++) {
    const t = a + ((2 * Math.PI - 2 * a) * i) / n;
    pts.push(left + R * Math.cos(t), cy + R * Math.sin(t));
  }
  pts.push(pts[0], pts[1]);
  return pts;
}

// 1000 strokes: plausible drawings of every size, and adversarial input.
export function fuzzStrokes(count = 1000, seed = 4242): StrokeCase[] {
  const rnd = mulberry32(seed);
  const out: StrokeCase[] = [];
  const U = (a: number, b: number) => a + (b - a) * rnd();
  const kinds: [string, number, () => number[]][] = [
    ['blob', 30, () => blob(rnd, U(300, 900), U(200, 600), Math.exp(U(Math.log(15), Math.log(450))), { wobble: U(0, 0.6), jitter: U(0, 3), n: Math.floor(U(20, 600)), overshoot: rnd() < 0.3 ? U(0, 0.5) : 0, endGap: rnd() < 0.3 ? U(0, 40) : 0 })],
    ['medium blob', 20, () => blob(rnd, U(300, 900), U(200, 600), U(110, 200), { wobble: U(0, 0.45), jitter: U(0, 2), n: Math.floor(U(60, 400)) })],
    ['open arc', 6, () => blob(rnd, 500, 400, U(50, 300), { endGap: U(70, 300), n: 200 })],
    ['star', 8, () => star(rnd, U(300, 900), U(300, 500), U(60, 350), Math.floor(U(3, 12)), U(0.15, 0.8), Math.floor(U(2, 20)))],
    ['figure eight', 4, () => {
      const R = U(40, 250);
      return Array.from({ length: 402 }, (_, i) => (i % 2 === 0 ? 500 + R * Math.sin((2 * Math.PI * (i >> 1)) / 200) : 400 + R * Math.sin((4 * Math.PI * (i >> 1)) / 200) / 2));
    }],
    ['spiral', 3, () => Array.from({ length: 600 }, (_, i) => {
      const t = (i >> 1) * 0.05;
      return i % 2 === 0 ? 500 + 8 * t * Math.cos(t) : 400 + 8 * t * Math.sin(t);
    })],
    ['dumbbell', 6, () => dumbbell(500, 400, U(60, 180), U(10, 200), U(2, 80))],
    ['rectangle', 6, () => {
      const w = Math.exp(U(Math.log(10), Math.log(900)));
      const hgt = Math.exp(U(Math.log(10), Math.log(700)));
      return polyline([100, 100, 100 + w, 100, 100 + w, 100 + hgt, 100, 100 + hgt], Math.floor(U(1, 30)), true);
    }],
    ['sliver', 4, () => blob(rnd, 500, 400, U(100, 400), { wobble: 0, jitter: 0 }).map((v, i) => (i % 2 === 1 ? 400 + (v - 400) * U(0.005, 0.12) : v))],
    ['scribble', 4, () => {
      const pts = [500, 400];
      for (let i = 0; i < 300; i++) pts.push(pts[pts.length - 2] + U(-15, 15), pts[pts.length - 1] + U(-15, 15));
      return pts;
    }],
    ['zigzag line', 2, () => Array.from({ length: 200 }, (_, i) => (i % 2 === 0 ? 300 + ((i >> 1) % 2) * 200 : 400))],
    ['degenerate', 4, () => {
      const r = rnd();
      if (r < 0.2) return [];
      if (r < 0.4) return [500, 400];
      if (r < 0.6) return Array.from({ length: 100 }, (_, i) => (i % 2 === 0 ? 500 : 400));
      if (r < 0.8) return [500, 400, 600, 400, NaN, 400, 600, 500, Infinity, 1, 500, 400];
      return [500, 400, 600, 400, 600, 500];
    }],
    ['dense circle', 2, () => blob(rnd, 500, 400, U(100, 300), { n: 10000, jitter: 0.5 })],
    ['double loop', 2, () => blob(rnd, 500, 400, U(80, 300), { overshoot: 2 * Math.PI, n: 400 })],
    ['far offset', 2, () => blob(rnd, 1e4 + U(0, 1e4), -1e4, U(80, 300), {})],
  ];
  const total = kinds.reduce((s, k) => s + k[1], 0);
  for (let i = 0; i < count; i++) {
    let r = rnd() * total;
    let k = 0;
    while (r >= kinds[k][1]) r -= kinds[k++][1];
    out.push({ kind: kinds[k][0], points: kinds[k][2]() });
  }
  return out;
}
