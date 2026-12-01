import { J01 } from '../audio/dsp/modal';
import { boundaryVertexMask, type Mesh } from '../spectral/mesh';
import { solveDrum } from '../spectral/solve';
import { PolygonShape } from './polygonShape';
import { buildResiduals, makeTarget, type Residuals, type Target } from './residuals';
import { meshValid, minAngleDeg, type ShapeModel } from './shapeModel';
import { SmoothShape } from './smoothShape';

// A polygon start may bring its own meshes for the coarse and fine phases, with the polygon they mesh (fixed
// topology; the mesh is mapped onto the current polygon); otherwise the mesher makes them.
export type InitialShape =
  | { kind: 'smooth'; K: number; params: number[] }
  | { kind: 'polygon'; polygon: number[]; sharpCorners?: 'clip' | 'ear'; meshes?: { polygon: number[]; coarse?: Mesh; fine?: Mesh } };

export interface Resolution {
  target: number; // mesh vertices
  max: number;
}

export interface SearchOptions {
  target: ArrayLike<number>; // ascending eigenvalues of the drum to find
  // Target for the coarse phase when one at matching resolution is known (the structured GWW meshes). Otherwise the
  // coarse phase uses defect correction: target t_n lambda_coarse_n / lambda_fine_n, the ratio measured once on the
  // starting shape, so the coarse search does not bend the shape to absorb its own discretization error.
  coarseTarget?: ArrayLike<number>;
  defectCorrection?: boolean; // default true
  nModes?: number; // residual modes (10 to 15), default 15
  coarse?: Resolution; // search mesh, default ~800 vertices
  fine?: Resolution | null; // polish mesh, default the live fine mesh; null skips the polish
  maxIter?: number; // coarse iterations, default 60
  polishIter?: number; // default 20
  minAngle?: number; // remesh below this (degrees), default 25 (the M4 minimum)
  seed?: number;
}

export interface Progress {
  start: number; // index of the start in a multi-start run
  phase: 'coarse' | 'fine';
  iter: number;
  rms: number; // rms relative eigenvalue residual
  mu: number;
  remeshed: boolean;
  outline: Float64Array; // current shape, counter-clockwise
  params: Float64Array;
  lambdas: Float64Array; // current eigenvalues used in the fit
  solves: number;
  ms: number;
}

export interface SearchResult {
  start: number;
  params: Float64Array;
  outline: Float64Array;
  rms: number; // final rms residual (on the fine mesh if polished)
  coarseRms: number;
  lambdas: Float64Array;
  iterations: number;
  solves: number;
  remeshes: number;
  ms: number;
  stop: string;
  kind: 'smooth' | 'polygon';
}

export const COARSE_SEARCH: Resolution = { target: 800, max: 950 };
export const FINE_SEARCH: Resolution = { target: 2600, max: 3000 };
const SOLVER_TOL = 1e-8;

export function createShape(init: InitialShape): ShapeModel {
  return init.kind === 'smooth' ? SmoothShape.create(init.K, init.params) : PolygonShape.create(init.polygon, init.sharpCorners ?? 'ear');
}

// Size of a disk with the target's fundamental: the natural first guess for r0, and the scale for step limits.
export function diskRadiusFor(lambda1: number): number {
  return J01 / Math.sqrt(lambda1);
}

// Edge of the equilateral triangle with the mesh's mean triangle area.
function typicalEdge(mesh: Mesh): number {
  let a = 0;
  const v = mesh.vertices;
  const t = mesh.triangles;
  for (let e = 0; e < t.length; e += 3) a += Math.abs((v[2 * t[e + 1]] - v[2 * t[e]]) * (v[2 * t[e + 2] + 1] - v[2 * t[e] + 1]) - (v[2 * t[e + 2]] - v[2 * t[e]]) * (v[2 * t[e + 1] + 1] - v[2 * t[e] + 1])) / 2;
  return Math.sqrt((4 * a) / (t.length / 3) / Math.sqrt(3));
}

// Dense Cholesky solve of (A + mu D) x = b, A symmetric positive semidefinite, D > 0 diagonal.
function dampedSolve(A: Float64Array, D: Float64Array, mu: number, b: Float64Array): Float64Array | null {
  const n = b.length;
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i * n + j] + (i === j ? mu * D[i] : 0);
      for (let k = 0; k < j; k++) s -= L[i * n + k] * L[j * n + k];
      if (i === j) {
        if (!(s > 0)) return null;
        L[i * n + i] = Math.sqrt(s);
      } else L[i * n + j] = s / L[j * n + j];
    }
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = b[i];
    for (let k = 0; k < i; k++) s -= L[i * n + k] * y[k];
    y[i] = s / L[i * n + i];
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i];
    for (let k = i + 1; k < n; k++) s -= L[k * n + i] * y[k];
    y[i] = s / L[i * n + i];
  }
  return y;
}

interface Eval {
  res: Residuals;
  lambdas: Float64Array;
  cost: number;
}

// Levenberg-Marquardt on the eigenvalue residuals, one start. A generator: it yields a Progress after every
// iteration, so a driver can stream intermediate shapes and stop between solves.
export class Search {
  readonly target: Target;
  private coarseTarget: Target;
  private readonly nev: number;
  private solves = 0;
  private remeshes = 0;
  private readonly t0 = performance.now();
  private readonly scale: number;
  shape: ShapeModel;
  private readonly given: { polygon?: number[]; coarse?: Mesh; fine?: Mesh };

  constructor(
    readonly opts: SearchOptions,
    init: InitialShape,
    readonly start = 0,
  ) {
    this.target = makeTarget(opts.target, opts.nModes ?? 15);
    this.coarseTarget = opts.coarseTarget ? { t: Float64Array.from({ length: this.target.t.length }, (_, i) => opts.coarseTarget![i]), clusters: this.target.clusters } : this.target;
    this.nev = this.target.t.length + 3;
    this.scale = diskRadiusFor(this.target.t[0]);
    this.shape = createShape(init);
    this.given = init.kind === 'polygon' ? (init.meshes ?? {}) : {};
  }

  // Defect correction (see SearchOptions.coarseTarget): one fine solve of the starting shape.
  private correctCoarseTarget(): void {
    if (this.opts.coarseTarget || this.opts.defectCorrection === false || this.opts.fine === null) return;
    const fine = this.opts.fine ?? FINE_SEARCH;
    const probe = this.shape.clone();
    const m = this.given.fine;
    if (m && this.given.polygon && probe instanceof PolygonShape) {
      const current = probe.params.slice();
      probe.setParams(this.given.polygon);
      probe.adopt(m, boundaryVertexMask(m));
      probe.setParams(current);
    } else probe.remesh(fine.target, fine.max, (this.opts.seed ?? 1) + 7777);
    const n = this.target.t.length;
    const lf = solveDrum(probe.mesh, { nev: this.nev, tol: SOLVER_TOL }).values;
    const lc = solveDrum(this.shape.mesh, { nev: this.nev, tol: SOLVER_TOL }).values;
    this.solves += 2;
    this.coarseTarget = { t: Float64Array.from({ length: n }, (_, i) => (this.target.t[i] * lc[i]) / lf[i]), clusters: this.target.clusters };
  }

  // The start of a phase: a given mesh of the initial polygon, mapped to the current polygon, or a fresh mesh.
  private startPhase(phase: 'coarse' | 'fine', level: Resolution): void {
    const m = this.given[phase];
    if (m && this.given.polygon && this.shape instanceof PolygonShape) {
      const current = this.shape.params.slice();
      this.shape.setParams(this.given.polygon);
      this.shape.adopt(m, boundaryVertexMask(m));
      this.shape.setParams(current);
      this.remeshes++;
    } else this.remesh(level);
  }

  private evaluate(shape: ShapeModel, target: Target): Eval {
    const spec = solveDrum(shape.mesh, { nev: this.nev, tol: SOLVER_TOL });
    this.solves++;
    const res = buildResiduals(shape, spec, target, true);
    let cost = 0;
    for (const x of res.r) cost += x * x;
    return { res, lambdas: spec.values.slice(0, this.target.t.length), cost };
  }

  private remesh(level: Resolution): void {
    this.shape.remesh(level.target, level.max, (this.opts.seed ?? 1) + this.remeshes);
    this.remeshes++;
  }

  private progress(phase: 'coarse' | 'fine', iter: number, ev: Eval, mu: number, remeshed: boolean): Progress {
    return {
      start: this.start,
      phase,
      iter,
      rms: ev.res.rms,
      mu,
      remeshed,
      outline: this.shape.outline(),
      params: this.shape.params.slice(),
      lambdas: ev.lambdas,
      solves: this.solves,
      ms: performance.now() - this.t0,
    };
  }

  // Coarse phase with continuation in modes and in shape detail: the lowest 4 modes with harmonics k <= 2 free
  // (size and elongation), then 8 modes with k <= 4, then everything. Early steps then neither chase reorderings
  // among the higher modes nor spend high harmonics on matching the low modes. Iterations come out of maxIter.
  private *coarseStages(level: Resolution, maxIter: number): Generator<Progress, { ev: Eval; iters: number; stop: string }> {
    const n = this.coarseTarget.t.length;
    const stages = [
      { m: 4, K: 2 },
      { m: 8, K: 4 },
    ].filter((s) => s.m < n);
    let iters = 0;
    for (const s of stages) {
      const sub = makeTarget(this.coarseTarget.t, s.m, 0.01);
      const r = yield* this.lm('coarse', level, Math.max(5, Math.floor(maxIter / 4)), sub, s.K);
      iters += r.iters;
    }
    const r = yield* this.lm('coarse', level, Math.max(5, maxIter - iters), this.coarseTarget);
    return { ...r, iters: iters + r.iters };
  }

  private *lm(phase: 'coarse' | 'fine', level: Resolution, maxIter: number, target: Target, maxK = Infinity): Generator<Progress, { ev: Eval; iters: number; stop: string }> {
    const minAngle = this.opts.minAngle ?? 25;
    let ev = this.evaluate(this.shape, target);
    const P = this.shape.params.length;
    let mu = phase === 'coarse' ? 1e-2 : 1e-3;
    // Plateau: the coarse phase stops once three accepted steps in a row each gain under 0.5% (it has reached its
    // discretization floor); the polish stops at 1e-4.
    const plateau = phase === 'coarse' ? 5e-3 : 1e-4;
    let stall = 0;
    let stop = 'iterations';
    let iter = 0;
    for (; iter < maxIter; iter++) {
      const J = ev.res.J!;
      const r = ev.res.r;
      const A = new Float64Array(P * P);
      const g = new Float64Array(P);
      for (let i = 0; i < r.length; i++) {
        for (let a = 0; a < P; a++) {
          const ja = J[i * P + a];
          g[a] -= ja * r[i];
          for (let b = 0; b <= a; b++) A[a * P + b] += ja * J[i * P + b];
        }
      }
      let dmax = 0;
      for (let a = 0; a < P; a++) {
        for (let b = 0; b < a; b++) A[b * P + a] = A[a * P + b];
        dmax = Math.max(dmax, A[a * P + a]);
      }
      // Damping diagonal floored relative to its largest entry (see ShapeModel.dampingFloor), plus a stiff penalty
      // on the exact null directions (rigid motions), so steps never wander along them.
      const D = Float64Array.from({ length: P }, (_, a) => Math.max(A[a * P + a], this.shape.dampingFloor * dmax));
      // Frozen parameters (harmonic above maxK): decoupled, zero step.
      for (let a = 0; a < P; a++) {
        if (this.shape.harmonic(a) <= maxK) continue;
        for (let b = 0; b < P; b++) A[a * P + b] = A[b * P + a] = 0;
        A[a * P + a] = 1;
        D[a] = 1;
        g[a] = 0;
      }
      for (const u of this.shape.gauge()) {
        let uu = 0;
        for (const x of u) uu += x * x;
        if (!(uu > 0)) continue;
        for (let a = 0; a < P; a++) for (let b = 0; b < P; b++) A[a * P + b] += (dmax * u[a] * u[b]) / uu;
      }
      // Trust radius: 8% of the drum's size. On a given fixed mesh (which a remesh would replace) also at most 0.6 of
      // a typical element edge, so one step cannot crush the elements next to a moving corner.
      const cap = this.given[phase] ? Math.min(0.08 * this.scale, 0.6 * typicalEdge(this.shape.mesh)) : 0.08 * this.scale;
      let accepted = false;
      for (let tries = 0; tries < 40 && !accepted; tries++) {
        const step = dampedSolve(A, D, mu, g);
        // Trust region: more damping until no vertex moves farther than the cap.
        if (!step || this.shape.stepSize(step) > cap) {
          mu *= 3;
          continue;
        }
        const trial = this.shape.clone();
        trial.setParams(this.shape.params.map((x, a) => x + step[a]));
        if (!meshValid(trial.mesh)) {
          mu *= 3;
          continue;
        }
        // Predicted cost from the linear model, |r + J step|^2.
        let pred = 0;
        for (let i = 0; i < r.length; i++) {
          let s = r[i];
          for (let a = 0; a < P; a++) s += J[i * P + a] * step[a];
          pred += s * s;
        }
        const tev = this.evaluate(trial, target);
        const ratio = (ev.cost - tev.cost) / Math.max(ev.cost - pred, 1e-300);
        if (tev.cost < ev.cost) {
          const gain = (ev.cost - tev.cost) / ev.cost;
          stall = gain < plateau ? stall + 1 : 0;
          this.shape = trial;
          ev = tev;
          if (ratio > 0.75) mu = Math.max(mu / 3, 1e-12);
          else if (ratio < 0.25) mu *= 2;
          accepted = true;
        } else mu *= 3;
      }
      let remeshed = false;
      if (accepted && minAngleDeg(this.shape.mesh) < minAngle) {
        this.remesh(level);
        ev = this.evaluate(this.shape, target);
        remeshed = true;
      }
      yield this.progress(phase, iter + 1, ev, mu, remeshed);
      if (!accepted) {
        stop = 'no decrease';
        break;
      }
      if (ev.res.rms < 1e-10) {
        stop = 'residual';
        break;
      }
      if (stall >= 3) {
        stop = 'stalled';
        break;
      }
    }
    return { ev, iters: iter + 1, stop };
  }

  *run(): Generator<Progress, SearchResult> {
    const coarse = this.opts.coarse ?? COARSE_SEARCH;
    this.startPhase('coarse', coarse);
    this.correctCoarseTarget();
    const c = yield* this.coarseStages(coarse, this.opts.maxIter ?? 60);
    let final = c;
    const fine = this.opts.fine === undefined ? FINE_SEARCH : this.opts.fine;
    if (fine) {
      this.startPhase('fine', fine);
      final = yield* this.lm('fine', fine, this.opts.polishIter ?? 20, this.target);
    }
    return {
      start: this.start,
      params: this.shape.params.slice(),
      outline: this.shape.outline(),
      rms: final.ev.res.rms,
      coarseRms: c.ev.res.rms,
      lambdas: final.ev.lambdas,
      iterations: c.iters + (fine ? final.iters : 0),
      solves: this.solves,
      remeshes: this.remeshes,
      ms: performance.now() - this.t0,
      stop: c.stop + (fine ? ` / ${final.stop}` : ''),
      kind: this.shape.kind,
    };
  }

  // The coarse phase alone (for multi-start): returns the shape it reached.
  *runCoarse(): Generator<Progress, SearchResult> {
    const coarse = this.opts.coarse ?? COARSE_SEARCH;
    this.startPhase('coarse', coarse);
    this.correctCoarseTarget();
    const c = yield* this.coarseStages(coarse, this.opts.maxIter ?? 60);
    return {
      start: this.start,
      params: this.shape.params.slice(),
      outline: this.shape.outline(),
      rms: c.ev.res.rms,
      coarseRms: c.ev.res.rms,
      lambdas: c.ev.lambdas,
      iterations: c.iters,
      solves: this.solves,
      remeshes: this.remeshes,
      ms: performance.now() - this.t0,
      stop: c.stop,
      kind: this.shape.kind,
    };
  }

  // Fine polish of the current shape.
  *polish(): Generator<Progress, SearchResult> {
    const fine = this.opts.fine ?? FINE_SEARCH;
    this.startPhase('fine', fine);
    const f = yield* this.lm('fine', fine, this.opts.polishIter ?? 20, this.target);
    return {
      start: this.start,
      params: this.shape.params.slice(),
      outline: this.shape.outline(),
      rms: f.ev.res.rms,
      coarseRms: NaN,
      lambdas: f.ev.lambdas,
      iterations: f.iters,
      solves: this.solves,
      remeshes: this.remeshes,
      ms: performance.now() - this.t0,
      stop: f.stop,
      kind: this.shape.kind,
    };
  }
}

// Several starts on the coarse mesh; the one with the smallest residual is polished on the fine mesh.
export function* multiStart(opts: SearchOptions, inits: InitialShape[]): Generator<Progress, { best: SearchResult; starts: SearchResult[] }> {
  const searches = inits.map((init, i) => new Search({ ...opts, seed: (opts.seed ?? 1) + 101 * i }, init, i));
  const starts: SearchResult[] = [];
  for (const s of searches) starts.push(yield* s.runCoarse());
  let bi = 0;
  for (let i = 1; i < starts.length; i++) if (starts[i].rms < starts[bi].rms) bi = i;
  let best = starts[bi];
  if (opts.fine !== null) {
    const p = yield* searches[bi].polish();
    best = { ...p, coarseRms: starts[bi].rms, iterations: starts[bi].iterations + p.iterations };
  }
  return { best, starts };
}

// A near-circle start with the target's fundamental and a small random asymmetry (never exactly symmetric).
export function nearCircle(lambda1: number, K: number, rnd: () => number, amplitude = 0.02): InitialShape {
  const params = [Math.log(diskRadiusFor(lambda1))];
  for (let k = 1; k <= K; k++) params.push(amplitude * (2 * rnd() - 1), amplitude * (2 * rnd() - 1));
  return { kind: 'smooth', K, params };
}
