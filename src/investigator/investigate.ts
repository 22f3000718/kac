import { perimeter, signedArea } from '../geom/polygon';
import { weylEstimates, type WeylEstimates } from '../inverse/heatTrace';
import { nearCircle, type InitialShape, type Progress, type SearchOptions, type SearchResult } from '../inverse/search';
import { shapeError } from '../inverse/shapeError';
import { mulberry32 } from '../spectral/rng';

// The spectral investigator: deterministic code around the shape search. From a spectrum alone it estimates area
// and perimeter (heat trace), runs several searches from different starts, compares what they find and gives a
// verdict in fixed wording. In candidate mode it checks given outlines against the spectrum instead.

// Thresholds, measured on tool runs (docs/RESULTS.md, M6): good fits reach residual_20 6e-5 to 5.7e-4, a near
// miss 2.2e-3, local minima 1.3e-2 and above.
export const FIT_RESIDUAL = 1e-3; // rms relative mismatch of the first COMPARE_MODES eigenvalues
export const DISTINCT_SHAPE = 0.1; // aligned symmetric-difference area over area
export const COMPARE_MODES = 20;

export type Verdict = 'one' | 'several' | 'none';
export const VERDICT_TEXT: Record<Verdict, string> = { one: 'One drum fits', several: 'Several distinct drums fit', none: 'No fit found' };
export const VERDICT_NOTE: Record<Verdict, string> = {
  one: 'Every outline that fits agrees with the others to within 10% of its area. That is evidence, not proof: it does not rule out a different drum with the same spectrum.',
  several: 'At least two outlines that differ by more than 10% of their area both match the first 20 eigenvalues to within 0.1% rms.',
  none: 'Nothing matched the first 20 eigenvalues to within 0.1% rms.',
};

export interface InvestigatorEnv {
  search(options: SearchOptions, inits: InitialShape[], onProgress: (p: Progress) => void): Promise<SearchResult>;
  spectrum(outline: Float64Array, corners: 'clip' | 'ear'): Promise<Float64Array>; // 40 eigenvalues, live fine mesh
}

export interface Candidate {
  label: string; // neutral, assigned after shuffling
  outline: Float64Array;
}

export interface Fitted {
  id: string; // S1, S2, ... for searches; the label for candidates
  outline: Float64Array;
  lambdas: Float64Array;
  residual20: number;
  fits: boolean;
  area: number;
  perimeter: number;
}

export interface SearchRun extends Fitted {
  start: string;
  residual: number; // the search's own final residual
  iterations: number;
  ms: number;
}

export interface Pair {
  a: string;
  b: string;
  shapeDistance: number;
  spectralDistance: number;
}

export interface Conclusion {
  verdict: Verdict;
  groups: string[][]; // fitting outlines, grouped by DISTINCT_SHAPE
  pairs: Pair[];
}

export function rmsRelative(a: ArrayLike<number>, b: ArrayLike<number>, n = COMPARE_MODES): number {
  const m = Math.min(n, a.length, b.length);
  let s = 0;
  for (let i = 0; i < m; i++) s += (a[i] / b[i] - 1) ** 2;
  return Math.sqrt(s / m);
}

// Symmetric in the two spectra: relative to their mean.
export function spectralDistance(a: ArrayLike<number>, b: ArrayLike<number>, n = COMPARE_MODES): number {
  const m = Math.min(n, a.length, b.length);
  let s = 0;
  for (let i = 0; i < m; i++) s += ((2 * (a[i] - b[i])) / (a[i] + b[i])) ** 2;
  return Math.sqrt(s / m);
}

export function compareShapes(a: Fitted, b: Fitted): Pair {
  return { a: a.id, b: b.id, shapeDistance: shapeError(a.outline, b.outline).error, spectralDistance: spectralDistance(a.lambdas, b.lambdas) };
}

// Polygons with few corners keep them exactly; dense smooth outlines are meshed as curves.
export const cornersOf = (o: ArrayLike<number>): 'clip' | 'ear' => (o.length / 2 <= 64 ? 'ear' : 'clip');

export async function fit(id: string, outline: Float64Array, target: Float64Array, env: InvestigatorEnv): Promise<Fitted> {
  const lambdas = await env.spectrum(outline, cornersOf(outline));
  const residual20 = rmsRelative(lambdas, target);
  return { id, outline, lambdas, residual20, fits: residual20 < FIT_RESIDUAL, area: Math.abs(signedArea(outline)), perimeter: perimeter(outline) };
}

// Fitting outlines in groups of mutual shape distance at most DISTINCT_SHAPE (each joins the first group whose first
// member is that close). One group: one drum fits; several: distinct drums fit; none: no fit.
export function conclude(shapes: Fitted[]): Conclusion {
  const fitting = shapes.filter((s) => s.fits);
  const pairs: Pair[] = [];
  for (let i = 0; i < fitting.length; i++) for (let j = i + 1; j < fitting.length; j++) pairs.push(compareShapes(fitting[i], fitting[j]));
  const dist = (a: string, b: string) => pairs.find((p) => (p.a === a && p.b === b) || (p.a === b && p.b === a))!.shapeDistance;
  const groups: string[][] = [];
  for (const s of fitting) {
    const g = groups.find((g) => dist(g[0], s.id) <= DISTINCT_SHAPE);
    if (g) g.push(s.id);
    else groups.push([s.id]);
  }
  return { verdict: groups.length === 0 ? 'none' : groups.length === 1 ? 'one' : 'several', groups, pairs };
}

export type InvestigationEvent =
  | { type: 'estimates'; estimates: WeylEstimates }
  | { type: 'search-start'; index: number; start: string }
  | { type: 'progress'; index: number; progress: Progress }
  | { type: 'search-done'; index: number; run: SearchRun }
  | { type: 'candidate'; fitted: Fitted }
  | { type: 'conclusion'; conclusion: Conclusion };

// Three starts: a near-circle of the target's fundamental with 2% random harmonics, then two with 8%.
export const STARTS = [0.02, 0.08, 0.08];
// Searches fit 20 modes, the same ones the verdict judges: on the ten mystery drums 26 of 30 searches then fit,
// against 22 of 30 with the 15 modes of the plain solve.
export const SEARCH_MODES = 20;

export interface MysteryReport extends Conclusion {
  estimates: WeylEstimates;
  runs: SearchRun[];
}

export async function investigateSpectrum(target: Float64Array, env: InvestigatorEnv, opts: { seed: number; modes?: number; onEvent?: (e: InvestigationEvent) => void; signal?: AbortSignal }): Promise<MysteryReport> {
  const emit = opts.onEvent ?? (() => undefined);
  const estimates = weylEstimates(target);
  emit({ type: 'estimates', estimates });
  // The starts run concurrently (the page gives each its own worker); the result does not depend on the order.
  const runOne = async (i: number): Promise<SearchRun> => {
    if (opts.signal?.aborted) throw new Error('cancelled');
    const start = `near-circle, ${Math.round(100 * STARTS[i])}% random harmonics`;
    emit({ type: 'search-start', index: i, start });
    const init = nearCircle(target[0], 6, mulberry32(opts.seed * 101 + 13 * i + 1), STARTS[i]);
    const t0 = performance.now();
    const r = await env.search({ target, nModes: opts.modes ?? SEARCH_MODES, seed: opts.seed + 7 * i }, [init], (p) => emit({ type: 'progress', index: i, progress: p }));
    const ms = performance.now() - t0;
    const f = await fit(`S${i + 1}`, r.outline, target, env);
    const run: SearchRun = { ...f, start, residual: r.rms, iterations: r.iterations, ms };
    emit({ type: 'search-done', index: i, run });
    return run;
  };
  const runs = await Promise.all(STARTS.map((_, i) => runOne(i)));
  const c = conclude(runs);
  emit({ type: 'conclusion', conclusion: c });
  return { ...c, estimates, runs };
}

export interface CandidateReport extends Conclusion {
  estimates: WeylEstimates;
  candidates: Fitted[];
}

export async function checkCandidates(target: Float64Array, candidates: Candidate[], env: InvestigatorEnv, onEvent?: (e: InvestigationEvent) => void): Promise<CandidateReport> {
  const emit = onEvent ?? (() => undefined);
  const estimates = weylEstimates(target);
  emit({ type: 'estimates', estimates });
  const fitted: Fitted[] = [];
  for (const c of candidates) {
    const f = await fit(c.label, c.outline, target, env);
    fitted.push(f);
    emit({ type: 'candidate', fitted: f });
  }
  const c = conclude(fitted);
  emit({ type: 'conclusion', conclusion: c });
  return { ...c, estimates, candidates: fitted };
}

// Neutral labels in a random order: the checker and the screen see "candidate 1", "candidate 2", ...; `source` maps
// each back to the caller's list (used only for Reveal).
export function lineup(outlines: Float64Array[], rnd: () => number): { candidates: Candidate[]; source: number[] } {
  const order = outlines.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return { candidates: order.map((k, i) => ({ label: `candidate ${i + 1}`, outline: outlines[k] })), source: order };
}

// The decoy: a rectangle with the same area and perimeter as the given polygon, so the first two heat-trace terms
// cannot tell them apart; only the spectrum beyond them can.
export function decoyRectangle(p: Float64Array): Float64Array {
  const A = Math.abs(signedArea(p));
  const L = perimeter(p);
  const s = L / 2;
  const disc = s * s - 4 * A;
  if (!(disc > 0)) throw new Error('no rectangle with this area and perimeter');
  const a = (s + Math.sqrt(disc)) / 2;
  const b = A / a;
  return Float64Array.from([0, 0, a, 0, a, b, 0, b]);
}
