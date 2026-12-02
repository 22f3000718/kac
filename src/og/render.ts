import { PointLocator } from '../geom/locator';
import { gwwMesh, gwwPolygon } from '../spectral/meshgen/gww';
import type { Mesh } from '../spectral/mesh';
import { solveDrum } from '../spectral/solve';

// The share image (1200 x 630): drums A and B of Gordon, Webb and Wolpert at the same eigenvalue, each showing its own
// eigenfunction, rendered from the P1 FEM solution itself. Colour is the field value (cyan positive, amber negative),
// bright lines are its zero set (|phi| below one pixel of its gradient), and the rim is the outline.

const W = 1200;
const H = 630;
const SS = 3; // supersampling per axis

interface Drum {
  mesh: Mesh;
  phi: Float64Array;
  locator: PointLocator;
  grad: Float64Array; // |grad phi| per triangle (constant for P1)
  poly: Float64Array;
  ox: number; // world -> pixel: x = ox + s X, y = oy - s Y
  oy: number;
}

function prepare(name: 'A' | 'B', mode: number, cx: number, s: number): { drum: Drum; lambda: number } {
  const mesh = gwwMesh(name, 40);
  const sp = solveDrum(mesh, { nev: mode + 4 });
  const nv = mesh.vertices.length / 2;
  const phi = sp.modes.slice(mode * nv, (mode + 1) * nv);
  let m = 0;
  for (const x of phi) m = Math.max(m, Math.abs(x));
  for (let i = 0; i < nv; i++) phi[i] /= m;
  const v = mesh.vertices;
  const t = mesh.triangles;
  const grad = new Float64Array(t.length / 3);
  for (let e = 0; e < t.length; e += 3) {
    const [a, b, c] = [t[e], t[e + 1], t[e + 2]];
    const x1 = v[2 * b] - v[2 * a], y1 = v[2 * b + 1] - v[2 * a + 1];
    const x2 = v[2 * c] - v[2 * a], y2 = v[2 * c + 1] - v[2 * a + 1];
    const d1 = phi[b] - phi[a], d2 = phi[c] - phi[a];
    const det = x1 * y2 - x2 * y1;
    grad[e / 3] = Math.hypot((d1 * y2 - d2 * y1) / det, (x1 * d2 - x2 * d1) / det);
  }
  const poly = gwwPolygon(name);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < poly.length; i += 2) {
    x0 = Math.min(x0, poly[i]);
    x1 = Math.max(x1, poly[i]);
    y0 = Math.min(y0, poly[i + 1]);
    y1 = Math.max(y1, poly[i + 1]);
  }
  return { drum: { mesh, phi, locator: new PointLocator(mesh), grad, poly, ox: cx - s * (x0 + x1) / 2, oy: H / 2 + s * (y0 + y1) / 2 }, lambda: sp.values[mode] };
}

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const u = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - ax - u * dx, py - ay - u * dy);
}

export function renderOg(mode = 7): { rgba: Uint8Array; width: number; height: number; lambdas: [number, number] } {
  const s = 145; // px per world unit: both drums fit with a margin
  const a = prepare('A', mode, W * 0.29, s);
  const b = prepare('B', mode, W * 0.71, s);
  const drums = [a.drum, b.drum];
  const out = new Uint8Array(W * H * 4);
  const bg = [4, 6, 10];
  const cyan = [143, 211, 255];
  const amber = [255, 197, 107];
  for (let py = 0; py < H; py++) {
    for (let px = 0; px < W; px++) {
      let r = 0, g = 0, bl = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = px + (sx + 0.5) / SS;
          const y = py + (sy + 0.5) / SS;
          // Faint vignette on the background.
          const vg = 1 - 0.35 * Math.hypot((x - W / 2) / W, (y - H / 2) / H);
          let c = [bg[0] * vg, bg[1] * vg, bg[2] * vg + 4 * vg];
          for (const d of drums) {
            const X = (x - d.ox) / s;
            const Y = (d.oy - y) / s;
            const hit = d.locator.locate(X, Y);
            let rim = Infinity;
            for (let i = 0, j = d.poly.length / 2 - 1; i < d.poly.length / 2; j = i++) rim = Math.min(rim, segDist(X, Y, d.poly[2 * j], d.poly[2 * j + 1], d.poly[2 * i], d.poly[2 * i + 1]) * s);
            if (hit) {
              const val = hit.weights[0] * d.phi[hit.vertices[0]] + hit.weights[1] * d.phi[hit.vertices[1]] + hit.weights[2] * d.phi[hit.vertices[2]];
              const k = Math.pow(Math.abs(val), 0.7);
              const tint = val >= 0 ? cyan : amber;
              c = [c[0] + 0.55 * k * tint[0], c[1] + 0.55 * k * tint[1], c[2] + 0.55 * k * tint[2]];
              // Zero set: |phi| within about 1.3 px of zero along the gradient.
              const dpx = Math.abs(val) / (d.grad[hit.triangle] / s + 1e-12);
              const line = Math.exp(-((dpx / 1.3) ** 2));
              c = [c[0] + line * (230 - c[0]), c[1] + line * (246 - c[1]), c[2] + line * (255 - c[2])];
            }
            const rl = Math.exp(-((rim / 1.6) ** 2));
            c = [c[0] + rl * (150 - c[0]), c[1] + rl * (195 - c[1]), c[2] + rl * (240 - c[2])];
          }
          r += c[0];
          g += c[1];
          bl += c[2];
        }
      }
      const o = 4 * (py * W + px);
      const n = SS * SS;
      out[o] = Math.min(255, Math.round(r / n));
      out[o + 1] = Math.min(255, Math.round(g / n));
      out[o + 2] = Math.min(255, Math.round(bl / n));
      out[o + 3] = 255;
    }
  }
  return { rgba: out, width: W, height: H, lambdas: [a.lambda, b.lambda] };
}
