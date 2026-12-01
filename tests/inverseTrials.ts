import { meshToTarget } from '../src/mesh/mesher';
import { multiStart, nearCircle, Search, type InitialShape, type Progress, type SearchOptions, type SearchResult } from '../src/inverse/search';
import { ellipse } from '../src/inverse/shapeError';
import { SmoothShape } from '../src/inverse/smoothShape';
import { gwwMesh, gwwPolygon, type GwwDrum } from '../src/spectral/meshgen/gww';
import { solveDrum } from '../src/spectral/solve';

type Rnd = () => number;

// Target spectrum of a true outline: its own fine mesh (seed different from any search mesh), 24 eigenvalues.
export function spectrumOf(outline: Float64Array, seed = 99): Float64Array {
  const m = meshToTarget(outline, { target: 2600, max: 3000, seed, sharpCorners: 'clip' });
  if (!m.ok) throw new Error(m.detail);
  return solveDrum(m.mesh, { nev: 24 }).values;
}

// Aspect 1.2 to 2, area that of a disk of radius 0.8, random orientation and position.
export function randomEllipse(rnd: Rnd): { aspect: number; truth: Float64Array; t: Float64Array } {
  const aspect = 1.2 + 0.8 * rnd();
  const truth = ellipse(0.8 * Math.sqrt(aspect), 0.8 / Math.sqrt(aspect), Math.PI * rnd(), rnd() - 0.5, rnd() - 0.5);
  return { aspect, truth, t: spectrumOf(truth) };
}

// Smooth random target: K <= 4, coefficients uniform in [-A / k, A / k] with A = 0.25 (moderate), r0 = 0.8.
export function randomSmooth(rnd: Rnd, K = 4, A = 0.25): { params: number[]; truth: Float64Array; t: Float64Array } {
  const params = [Math.log(0.8)];
  for (let k = 1; k <= K; k++) params.push(((2 * rnd() - 1) * A) / k, ((2 * rnd() - 1) * A) / k);
  const truth = SmoothShape.create(K, params).outline(512);
  return { params, truth, t: spectrumOf(truth) };
}

export function drain<T>(g: Generator<Progress, T>, onProgress?: (p: Progress) => void): T {
  let r = g.next();
  while (!r.done) {
    onProgress?.(r.value);
    r = g.next();
  }
  return r.value;
}

export function searchFrom(opts: SearchOptions, init: InitialShape, onProgress?: (p: Progress) => void): SearchResult {
  return drain(new Search(opts, init).run(), onProgress);
}

export function multiFrom(opts: SearchOptions, inits: InitialShape[]): { best: SearchResult; starts: SearchResult[] } {
  return drain(multiStart(opts, inits));
}

// Five starts: one near-circle with 2% asymmetry and four with 8%, all different.
export function fiveStarts(t: Float64Array, rnd: Rnd, K = 6): InitialShape[] {
  return [0.02, 0.08, 0.08, 0.08, 0.08].map((a) => nearCircle(t[0], K, rnd, a));
}

// Every corner moved by 3 to 5% of its mean adjacent edge length, in a random direction.
export function jitterPolygon(P: ArrayLike<number>, rnd: Rnd): number[] {
  const n = P.length / 2;
  const out = Array.from(P);
  for (let j = 0; j < n; j++) {
    const a = (j + 1) % n;
    const b = (j + n - 1) % n;
    const la = Math.hypot(P[2 * a] - P[2 * j], P[2 * a + 1] - P[2 * j + 1]);
    const lb = Math.hypot(P[2 * b] - P[2 * j], P[2 * b + 1] - P[2 * j + 1]);
    const amp = (0.03 + 0.02 * rnd()) * 0.5 * (la + lb);
    const th = 2 * Math.PI * rnd();
    out[2 * j] += amp * Math.cos(th);
    out[2 * j + 1] += amp * Math.sin(th);
  }
  return out;
}

// GWW search from jittered drum `from`, target drum B. On the structured meshes the two drums are exactly isospectral
// at the discrete level (shared reference mesh), so each phase fits B's spectrum at its own resolution.
export const GWW_LEVELS = { coarse: 16, fine: 28 };
export function gwwTargets(): { coarse: Float64Array; fine: Float64Array } {
  return { coarse: solveDrum(gwwMesh('B', GWW_LEVELS.coarse), { nev: 24 }).values, fine: solveDrum(gwwMesh('B', GWW_LEVELS.fine), { nev: 24 }).values };
}

export function gwwSearch(from: GwwDrum, start: number[], targets: { coarse: Float64Array; fine: Float64Array }, onProgress?: (p: Progress) => void): SearchResult {
  const P = Array.from(gwwPolygon(from));
  return searchFrom(
    { target: targets.fine, coarseTarget: targets.coarse, nModes: 20 },
    { kind: 'polygon', polygon: start, sharpCorners: 'ear', meshes: { polygon: P, coarse: gwwMesh(from, GWW_LEVELS.coarse), fine: gwwMesh(from, GWW_LEVELS.fine) } },
    onProgress,
  );
}
