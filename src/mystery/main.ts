import { DrumAudio, type StrikeTiming } from '../audio/drumAudio';
import { makeDrumData, modeFrequency, type DrumData } from '../audio/dsp/modal';
import { DrumJobs } from '../draw/jobs';
import type { DrumJobResult } from '../draw/protocol';
import { perimeter, signedArea, inradius } from '../geom/polygon';
import { PointLocator } from '../geom/locator';
import { InverseSolver } from '../inverse/client';
import type { Progress } from '../inverse/search';
import { shapeError } from '../inverse/shapeError';
import { SmoothShape } from '../inverse/smoothShape';
import { checkCandidates, decoyRectangle, investigateSpectrum, lineup, VERDICT_TEXT, type InvestigationEvent, type InvestigatorEnv, type Verdict } from '../investigator/investigate';
import { InvestigatorPanel } from '../investigator/panel';
import { REFERENCE_SEED } from '../investigator/reference';
import { DrumRenderer, prepareRenderer } from '../render/drumRenderer';
import { ortho, type Mat4 } from '../render/gl';
import { MAX_MODE_TEXELS } from '../render/shaders';
import type { Mesh } from '../spectral/mesh';
import { gwwPolygon } from '../spectral/meshgen/gww';
import { mulberry32 } from '../spectral/rng';
import { VisualVoices } from '../visual/voices';
import gwwReplayData from './gwwReplay.json';
import { answerViewRadius, hiddenDrumParams, solveRequest } from './request';

const NC = 4 * MAX_MODE_TEXELS;

interface Panel {
  x: number; // CSS px, top-left of the panel in the stage
  y: number;
  w: number;
  h: number;
  cx: number; // world point at the panel centre
  cy: number;
  s: number; // CSS px per world unit
}

interface Installed {
  id: string;
  mesh: Mesh;
  data: DrumData;
  renderer: DrumRenderer;
  locator: PointLocator;
  f1: number;
  disp: Float32Array;
  field: Float32Array;
}

interface GwwReplay {
  target: number[];
  A: number[];
  B: number[];
  runs: { from: 'A' | 'B'; start: number[]; frames: { phase: string; iter: number; rms: number; polygon: number[] }[]; final: number[]; lambdas: number[]; rms: number; shapeErrorA: number; shapeErrorB: number }[];
}

const state = {
  ready: false,
  error: '',
  mode: 'mystery' as 'mystery' | 'gww',
  hiddenReady: false,
  solve: null as null | { ms: number; rms: number; events: number; iterations: number; frameIntervals: number[]; shapeError: number | null },
  solving: false,
  gwwDone: false,
  taps: [] as StrikeTiming[],
  drawErrors: [] as string[],
  sent: 0,
  investigation: null as null | { kind: 'mystery' | 'gww' | 'decoy'; done: boolean; verdict: Verdict | null; fits: boolean[]; ms: number; error: string },
};
(window as unknown as { __mystery: typeof state }).__mystery = state;

const centroid = (p: ArrayLike<number>): [number, number] => {
  let cx = 0, cy = 0, a = 0;
  const n = p.length >> 1;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const c = p[2 * j] * p[2 * i + 1] - p[2 * i] * p[2 * j + 1];
    a += c;
    cx += (p[2 * j] + p[2 * i]) * c;
    cy += (p[2 * j + 1] + p[2 * i + 1]) * c;
  }
  return [cx / (3 * a), cy / (3 * a)];
};

// Distance from (cx, cy) along direction th to the first boundary crossing.
function rayRadius(p: ArrayLike<number>, cx: number, cy: number, th: number): number {
  const dx = Math.cos(th), dy = Math.sin(th);
  let best = Infinity;
  const n = p.length >> 1;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = p[2 * j] - cx, ay = p[2 * j + 1] - cy;
    const ex = p[2 * i] - p[2 * j], ey = p[2 * i + 1] - p[2 * j + 1];
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-15) continue;
    const t = (ax * ey - ay * ex) / den;
    const u = (ax * dy - ay * dx) / den;
    if (t > 0 && u >= 0 && u <= 1) best = Math.min(best, t);
  }
  return best;
}

async function main(): Promise<void> {
  const canvas = document.getElementById('gl') as HTMLCanvasElement;
  const ink = document.getElementById('ink') as HTMLCanvasElement;
  const ctx = ink.getContext('2d')!;
  const gl = canvas.getContext('webgl2', { antialias: true, powerPreference: 'high-performance' });
  if (!gl) throw new Error('WebGL2 is not available');
  prepareRenderer(gl);
  const status = document.getElementById('status')!;
  const audio = await DrumAudio.create();
  const visual = new VisualVoices(audio.ctx.sampleRate);
  audio.onStarted = (s) => visual.started(s);
  audio.onTiming = (t) => state.taps.push(t);
  const jobs = new DrumJobs();
  const solver = new InverseSolver();
  const panel = new InvestigatorPanel(document.getElementById('inv')!);

  let cssW = 1;
  let cssH = 1;
  const panels: [Panel, Panel] = [
    { x: 0, y: 0, w: 1, h: 1, cx: 0, cy: 0, s: 180 },
    { x: 0, y: 0, w: 1, h: 1, cx: 0, cy: 0, s: 180 },
  ];
  const layout = () => {
    const dpr = window.devicePixelRatio || 1;
    cssW = canvas.clientWidth;
    cssH = canvas.clientHeight;
    for (const c of [canvas, ink]) {
      c.width = Math.round(cssW * dpr);
      c.height = Math.round(cssH * dpr);
    }
    panels.forEach((p, i) => Object.assign(p, { x: (i * cssW) / 2, y: 0, w: cssW / 2, h: cssH }));
  };
  window.addEventListener('resize', layout);
  layout();
  // Fit a world radius R around (cx, cy) into the panel.
  const frame = (p: Panel, cx: number, cy: number, R: number) => Object.assign(p, { cx, cy, s: Math.min(180, (0.38 * Math.min(p.w, p.h)) / R) });
  const toPx = (p: Panel, X: number, Y: number): [number, number] => [p.x + p.w / 2 + (X - p.cx) * p.s, p.y + p.h / 2 - (Y - p.cy) * p.s];
  const toWorld = (p: Panel, x: number, y: number): [number, number] => [p.cx + (x - p.x - p.w / 2) / p.s, p.cy - (y - p.y - p.h / 2) / p.s];
  const viewProj = (p: Panel): Mat4 => ortho(p.cx - p.w / 2 / p.s, p.cx + p.w / 2 / p.s, p.cy - p.h / 2 / p.s, p.cy + p.h / 2 / p.s, -10, 10);
  const radiusOf = (o: ArrayLike<number>, c: [number, number]) => {
    let R = 0;
    for (let i = 0; i < o.length; i += 2) R = Math.max(R, Math.hypot(o[i] - c[0], o[i + 1] - c[1]));
    return R;
  };

  // ---- Drums ----
  const drums = new Map<string, Installed>();
  // DrumJobs cancels a running fine job when another starts; investigator solves go through this chain one at a time.
  let chain: Promise<unknown> = Promise.resolve();
  const solveFine = (polygon: Float64Array, corners: 'clip' | 'ear'): Promise<DrumJobResult & { ok: true }> => {
    const p = chain.then(async () => {
      const r = await jobs.run('fine', polygon, 40, 1, corners);
      if (!r.ok) throw new Error(`could not mesh: ${r.detail}`);
      return r;
    });
    chain = p.catch(() => undefined);
    return p;
  };
  const installResult = (id: string, r: DrumJobResult & { ok: true }): Installed => {
    const mesh = { vertices: r.vertices, triangles: r.triangles };
    const data = makeDrumData(r.values, r.modes, r.nVertices);
    audio.loadDrum(id, data);
    visual.loadDrum(id, data);
    drums.get(id)?.renderer.dispose();
    const d: Installed = { id, mesh, data, renderer: new DrumRenderer(gl, mesh, data), locator: new PointLocator(mesh), f1: modeFrequency(r.values[0]), disp: new Float32Array(NC), field: new Float32Array(NC) };
    drums.set(id, d);
    return d;
  };
  const install = async (id: string, polygon: Float64Array, sharpCorners: 'clip' | 'ear' = 'clip'): Promise<Installed> => {
    const r = await jobs.run('fine', polygon, 40, 1, sharpCorners);
    if (!r.ok) throw new Error(`could not mesh ${id}: ${r.detail}`);
    return installResult(id, r);
  };
  const dropDrum = (id: string) => {
    const d = drums.get(id);
    if (!d) return;
    d.renderer.dispose();
    drums.delete(id);
    audio.unloadDrum(id);
    visual.unloadDrum(id);
  };
  const strikeAt = (d: Installed, X: number, Y: number, time = performance.now()): boolean => {
    const hit = d.locator.locate(X, Y);
    if (!hit) return false;
    state.sent++;
    visual.prepare(state.sent, d.id, hit.vertices, hit.weights, 0.9);
    audio.strike(d.id, hit, 0.9, time, state.sent);
    return true;
  };

  // ---- Hidden drum ----
  let seed = Number(new URLSearchParams(location.search).get('seed') ?? Date.now() % 100000);
  type Hidden = { kind: 'game'; game: number } | { kind: 'polygon'; name: 'A' | 'B' };
  let hidden: { spec: Hidden; outline: Float64Array; center: [number, number]; radiusAt: (th: number) => number; drum: Installed | null; t: Float64Array | null } | null = null;
  let answer: { prev: Float64Array; next: Float64Array; at: number; final: boolean; outline: Float64Array; drumId: string | null; label: string } | null = null;
  let revealed: { aligned: Float64Array; error: number } | null = null;
  let handle: ReturnType<InverseSolver['start']> | null = null;
  const ripples: { x: number; y: number; t: number }[] = [];
  const solveBtn = document.getElementById('solve') as HTMLButtonElement;
  const revealBtn = document.getElementById('reveal') as HTMLButtonElement;
  const invBtn = document.getElementById('investigate') as HTMLButtonElement;
  // Candidate view: the right half shows the candidates side by side.
  let cands: { label: string; outline: Float64Array; drumId: string | null; fits: boolean | null; source: number; hidden: boolean; shown: boolean }[] | null = null;
  let run = 0; // investigation generation, so a stale one stops touching the screen

  const resetAnswer = () => {
    run++;
    handle?.cancel();
    state.solving = false;
    state.solve = null;
    answer = null;
    revealed = null;
    cands = null;
    revealBtn.disabled = true;
    for (const id of [...drums.keys()]) if (id !== 'mystery') dropDrum(id);
  };

  const loadHidden = async (spec: Hidden) => {
    resetAnswer();
    state.hiddenReady = false;
    solveBtn.disabled = invBtn.disabled = true;
    let outline: Float64Array;
    let center: [number, number];
    let radiusAt: (th: number) => number;
    if (spec.kind === 'polygon') {
      outline = gwwPolygon(spec.name);
      const ins = inradius(outline);
      center = [ins.x, ins.y];
      radiusAt = (th) => rayRadius(outline, ins.x, ins.y, th);
    } else {
      const shape = SmoothShape.create(3, hiddenDrumParams(spec.game));
      outline = shape.outline(256);
      center = [0, 0];
      radiusAt = (th) => shape.radius(th);
    }
    const h = { spec, outline, center, radiusAt, drum: null as Installed | null, t: null as Float64Array | null };
    hidden = h;
    status.textContent = 'tuning a hidden drum...';
    const corners = spec.kind === 'polygon' ? 'ear' : 'clip';
    const d = await install('mystery', outline, corners);
    if (hidden !== h) return;
    h.drum = d;
    // The target spectrum comes from the drum's reference mesh, never used to score a shape (investigator/reference.ts).
    const ref = await jobs.run('fine', outline, 40, REFERENCE_SEED, corners);
    if (hidden !== h) return;
    if (!ref.ok) throw new Error(`could not mesh the hidden drum: ${ref.detail}`);
    h.t = ref.values;
    state.hiddenReady = true;
    solveBtn.disabled = invBtn.disabled = spec.kind !== 'game';
    frame(panels[1], 0, 0, answerViewRadius(h.t));
    panel.reset('Spectral investigator', 'Press investigate: three searches from different starts, using only the spectrum, then a verdict. Or check candidate outlines against a hidden drum.');
    status.textContent = `a hidden drum, f1 ${d.f1.toFixed(1)} Hz. Tap the pad on the left to hear it, then press solve or investigate.`;
  };
  const newDrum = () => loadHidden({ kind: 'game', game: seed++ });

  const solve = () => {
    if (!hidden?.t || state.solving || hidden.spec.kind !== 'game') return;
    // The solver sees the spectrum only (and runs in its own worker); the answer panel is framed from it too.
    const t = hidden.t;
    const game = hidden.spec.game;
    resetAnswer();
    const req = solveRequest(t, game);
    const init = req.inits[0];
    const first = SmoothShape.create(6, init.kind === 'smooth' ? init.params : []).outline(256);
    answer = { prev: first, next: first, at: performance.now(), final: false, outline: first, drumId: null, label: 'listening for the shape...' };
    frame(panels[1], 0, 0, answerViewRadius(t));
    const t0 = performance.now();
    state.solving = true;
    state.solve = { ms: 0, rms: NaN, events: 0, iterations: 0, frameIntervals: [], shapeError: null };
    solveBtn.disabled = true;
    handle = solver.start(req.options, req.inits, (p: Progress) => {
      if (!answer) return;
      morph(p.outline, answer.label);
      state.solve!.events++;
      state.solve!.rms = p.rms;
      status.textContent = `solving: ${p.phase} mesh, iteration ${p.iter}, spectral residual ${p.rms.toExponential(2)}`;
    });
    handle.done
      .then(async ({ best }) => {
        const ms = performance.now() - t0;
        state.solve = { ...state.solve!, ms, rms: best.rms, iterations: best.iterations };
        state.solving = false;
        if (!answer) return;
        morph(best.outline, 'answer: tap to compare');
        answer.final = true;
        status.textContent = `solved in ${(ms / 1000).toFixed(1)} s: spectral residual ${best.rms.toExponential(2)} over ${best.lambdas.length} modes. Tap the answer to compare, or reveal.`;
        await install('answer', best.outline);
        answer.drumId = 'answer';
        revealBtn.disabled = false;
        solveBtn.disabled = false;
      })
      .catch((e: Error) => {
        state.solving = false;
        solveBtn.disabled = false;
        if (e.message !== 'cancelled') status.textContent = `search failed: ${e.message}`;
      });
  };

  // Morph: the drawn outline blends from the previous event's outline to the latest one over 150 ms.
  const currentOutline = (now: number): Float64Array => {
    if (!answer) return new Float64Array(0);
    const u = Math.min(1, (now - answer.at) / 150);
    const s = u * u * (3 - 2 * u);
    const { prev, next } = answer;
    if (prev.length !== next.length) return next;
    return Float64Array.from(next, (x, i) => prev[i] + s * (x - prev[i]));
  };
  const morph = (o: Float64Array, label: string) => {
    if (!answer || answer.final) {
      answer = { prev: o, next: o, at: performance.now(), final: false, outline: o, drumId: null, label };
      return;
    }
    answer.prev = currentOutline(performance.now());
    answer.next = o;
    answer.at = performance.now();
    answer.outline = o;
    answer.label = label;
  };

  // ---- Investigator ----
  const results = new Map<Float64Array, DrumJobResult & { ok: true }>();
  const env = (gen: number): InvestigatorEnv => ({
    search: (options, inits, onProgress) => {
      if (gen !== run) return Promise.reject(new Error('cancelled'));
      handle = solver.start(options, inits, onProgress);
      return handle.done.then((r) => r.best);
    },
    spectrum: async (o, corners) => {
      const r = await solveFine(o, corners);
      results.set(o, r);
      return r.values;
    },
  });
  const finish = (gen: number, verdict: Verdict, t0: number) => {
    if (gen !== run || !state.investigation) return;
    state.investigation.done = true;
    state.investigation.verdict = verdict;
    state.investigation.ms = performance.now() - t0;
    revealBtn.disabled = false;
    status.textContent = `${VERDICT_TEXT[verdict]}. Reveal shows the hidden outline and its true area and perimeter.`;
  };
  const failed = (gen: number, e: unknown) => {
    if (gen !== run || !state.investigation) return;
    state.investigation.error = e instanceof Error ? e.message : String(e);
    state.investigation.done = true;
    if (state.investigation.error !== 'cancelled') status.textContent = `investigation stopped: ${state.investigation.error}`;
  };

  const investigate = async () => {
    if (!hidden?.t || hidden.spec.kind !== 'game') return;
    resetAnswer();
    const gen = run;
    const t = hidden.t;
    const t0 = performance.now();
    state.investigation = { kind: 'mystery', done: false, verdict: null, fits: [], ms: 0, error: '' };
    panel.reset('Spectral investigator', 'From the spectrum alone: an area and perimeter estimate, then three searches from different near-circle starts. A shape fits when its first 20 eigenvalues match to 0.1% rms.');
    frame(panels[1], 0, 0, answerViewRadius(t));
    try {
      const report = await investigateSpectrum(t, env(gen), {
        seed: hidden.spec.game,
        onEvent: (e: InvestigationEvent) => {
          if (gen !== run) return;
          if (e.type === 'estimates') panel.estimates(e.estimates);
          else if (e.type === 'search-start') {
            if (e.index === 0) panel.section('Searches');
            panel.searchStart(`S${e.index + 1}`, e.start);
            if (answer) answer.final = true;
            status.textContent = `search ${e.index + 1} of 3`;
          } else if (e.type === 'progress') {
            panel.searchProgress(`S${e.index + 1}`, e.progress);
            morph(e.progress.outline, `S${e.index + 1}: ${e.progress.phase} mesh, iteration ${e.progress.iter}`);
          } else if (e.type === 'search-done') {
            panel.searchDone(e.run);
            state.investigation!.fits.push(e.run.fits);
          } else if (e.type === 'conclusion') panel.conclusion(e.conclusion);
        },
      });
      if (gen !== run) return;
      // The first fitting outline becomes the drum on the right.
      const best = report.runs.find((r) => r.fits) ?? [...report.runs].sort((a, b) => a.residual20 - b.residual20)[0];
      answer = { prev: best.outline, next: best.outline, at: performance.now(), final: true, outline: best.outline, drumId: null, label: `${best.id}${best.fits ? '' : ' (closest, does not fit)'}: tap to hear` };
      const r = results.get(best.outline);
      if (r) answer.drumId = installResult('answer', r).id;
      finish(gen, report.verdict, t0);
    } catch (e) {
      failed(gen, e);
    }
  };

  const checkCase = async (kase: 'gww' | 'decoy') => {
    setMode('mystery');
    await loadHidden({ kind: 'polygon', name: kase === 'gww' ? 'B' : 'A' });
    if (!hidden?.t) return;
    const gen = run;
    const t = hidden.t;
    const t0 = performance.now();
    const A = gwwPolygon('A');
    const outlines = kase === 'gww' ? [A, gwwPolygon('B')] : [A, decoyRectangle(A)];
    const hiddenSource = kase === 'gww' ? 1 : 0;
    const { candidates, source } = lineup(outlines, mulberry32(Number(new URLSearchParams(location.search).get('order') ?? Date.now() % 100000)));
    cands = candidates.map((c, i) => ({ label: c.label, outline: c.outline, drumId: null, fits: null, source: source[i], hidden: source[i] === hiddenSource, shown: false }));
    state.investigation = { kind: kase, done: false, verdict: null, fits: [], ms: 0, error: '' };
    panel.reset('Candidate check', `The hidden drum's spectrum against ${candidates.length} candidate outlines, in random order with neutral labels. A candidate fits when its first 20 eigenvalues match to 0.1% rms.`);
    try {
      const report = await checkCandidates(t, candidates, env(gen), (e) => {
        if (gen !== run || !cands) return;
        if (e.type === 'estimates') {
          panel.estimates(e.estimates);
          panel.section('Candidates');
        } else if (e.type === 'candidate') {
          panel.candidate(e.fitted);
          const c = cands.find((x) => x.label === e.fitted.id)!;
          c.fits = e.fitted.fits;
          const r = results.get(c.outline);
          if (r) c.drumId = installResult(`cand${cands.indexOf(c)}`, r).id;
          state.investigation!.fits.push(e.fitted.fits);
        } else if (e.type === 'conclusion') panel.conclusion(e.conclusion);
      });
      finish(gen, report.verdict, t0);
    } catch (e) {
      failed(gen, e);
    }
  };

  const reveal = () => {
    if (!hidden) return;
    const A = Math.abs(signedArea(hidden.outline));
    panel.truth(A, perimeter(hidden.outline));
    if (cands) {
      for (const c of cands) c.shown = true;
      const h = cands.find((c) => c.hidden)!;
      panel.mark(h.label, 'Reveal: this is the hidden drum.');
      status.textContent = `the hidden drum is ${h.label}${cands.every((c) => c.fits) ? '; the other candidate fits its spectrum just as well' : ''}`;
      return;
    }
    if (!answer?.final) return;
    const a = shapeError(answer.outline, hidden.outline);
    revealed = { aligned: a.aligned, error: a.error };
    if (state.solve) state.solve.shapeError = a.error;
    status.textContent = `the true outline (dashed), best aligned over rotation, translation and reflection: area mismatch ${(100 * a.error).toFixed(2)}%`;
  };

  // ---- GWW demonstration (recorded searches, bundled with the page) ----
  const replay = gwwReplayData as GwwReplay;
  let replayOn = false;
  let gwwStart = 0;
  const FRAME_MS = 220;
  const startReplay = () => {
    replayOn = true;
    state.gwwDone = false;
    for (const id of ['gwwA', 'gwwB']) dropDrum(id);
    replay.runs.forEach((r, i) => {
      const c = centroid(r.final);
      frame(panels[i], c[0], c[1], 1.15 * radiusOf(r.final, c));
    });
    gwwStart = performance.now();
    status.textContent = 'both searches chase the spectrum of drum B (first 20 eigenvalues)';
  };
  const replayPolygon = (i: number, now: number): { poly: Float64Array; frame: GwwReplay['runs'][0]['frames'][0] | null; done: boolean } => {
    const r = replay.runs[i];
    const f = (now - gwwStart) / FRAME_MS;
    const seq = [{ phase: 'start', iter: 0, rms: NaN, polygon: r.start }, ...r.frames];
    const k = Math.floor(f);
    if (k >= seq.length - 1) return { poly: Float64Array.from(r.final), frame: seq[seq.length - 1], done: true };
    const u = f - k;
    const a = seq[k].polygon;
    const b = seq[k + 1].polygon;
    return { poly: Float64Array.from(a, (x, j) => x + u * (b[j] - x)), frame: seq[k + 1], done: false };
  };
  const finishReplay = async () => {
    if (state.gwwDone) return;
    state.gwwDone = true;
    const lines = ['     target B   found from A   found from B'];
    for (let n = 0; n < 8; n++) lines.push(`${String(n + 1).padStart(2)}   ${replay.target[n].toFixed(4).padStart(8)}   ${replay.runs[0].lambdas[n].toFixed(4).padStart(12)}   ${replay.runs[1].lambdas[n].toFixed(4).padStart(12)}`);
    status.textContent =
      `Left: started near A, settled at A (${(100 * replay.runs[0].shapeErrorA).toFixed(3)}% from A, ${(100 * replay.runs[0].shapeErrorB).toFixed(0)}% from B): A satisfies B's spectrum. ` +
      `Right: started near B, settled at B. Same spectrum, two shapes. Tap both.\n${lines.join('\n')}`;
    await install('gwwA', Float64Array.from(replay.runs[0].final), 'ear');
    await install('gwwB', Float64Array.from(replay.runs[1].final), 'ear');
  };

  // ---- Modes and input ----
  const setMode = (m: 'mystery' | 'gww') => {
    state.mode = m;
    document.getElementById('m-mystery')!.classList.toggle('on', m === 'mystery');
    document.getElementById('m-gww')!.classList.toggle('on', m === 'gww');
    document.getElementById('mystery-ctl')!.hidden = m !== 'mystery';
    document.getElementById('gww-ctl')!.hidden = m !== 'gww';
    if (m === 'gww') startReplay();
    else if (hidden?.t) frame(panels[1], 0, 0, answerViewRadius(hidden.t));
  };
  document.getElementById('m-mystery')!.onclick = () => setMode('mystery');
  document.getElementById('m-gww')!.onclick = () => setMode('gww');
  document.getElementById('new')!.onclick = () => void newDrum();
  document.getElementById('replay')!.onclick = () => startReplay();
  document.getElementById('cand-gww')!.onclick = () => void checkCase('gww');
  document.getElementById('cand-decoy')!.onclick = () => void checkCase('decoy');
  solveBtn.onclick = solve;
  invBtn.onclick = () => void investigate();
  revealBtn.onclick = reveal;

  // Candidate columns inside the right half.
  const candPanel = (i: number, n: number): Panel => {
    const q = panels[1];
    const c = cands![i];
    const ce = centroid(c.outline);
    const p: Panel = { x: q.x + (i * q.w) / n, y: q.y, w: q.w / n, h: q.h, cx: 0, cy: 0, s: 180 };
    return frame(p, ce[0], ce[1], 1.1 * radiusOf(c.outline, ce));
  };

  canvas.addEventListener('pointerdown', (ev) => {
    if (audio.ctx.state !== 'running') void audio.ctx.resume();
    const r = canvas.getBoundingClientRect();
    const x = ev.clientX - r.left;
    const y = ev.clientY - r.top;
    const pi = x < cssW / 2 ? 0 : 1;
    const p = panels[pi];
    if (state.mode === 'mystery') {
      if (pi === 0 && hidden?.drum) {
        // Pad: the point at (rho, theta) of the pad circle is struck at rho r(theta) from the drum's centre.
        const R = 0.38 * Math.min(p.w, p.h);
        const dx = x - p.x - p.w / 2;
        const dy = -(y - p.y - p.h / 2);
        const rho = Math.hypot(dx, dy) / R;
        if (rho > 1) return;
        const th = Math.atan2(dy, dx);
        const rr = 0.97 * rho * hidden.radiusAt(th);
        if (strikeAt(hidden.drum, hidden.center[0] + rr * Math.cos(th), hidden.center[1] + rr * Math.sin(th), ev.timeStamp)) ripples.push({ x, y, t: performance.now() });
      } else if (pi === 1 && cands) {
        const i = Math.min(cands.length - 1, Math.floor(((x - p.x) / p.w) * cands.length));
        const d = cands[i].drumId ? drums.get(cands[i].drumId!) : undefined;
        if (d) strikeAt(d, ...toWorld(candPanel(i, cands.length), x, y), ev.timeStamp);
      } else if (pi === 1 && answer?.drumId) {
        const d = drums.get(answer.drumId);
        if (d) strikeAt(d, ...toWorld(p, x, y), ev.timeStamp);
      }
    } else {
      const d = drums.get(pi === 0 ? 'gwwA' : 'gwwB');
      if (d) strikeAt(d, ...toWorld(p, x, y), ev.timeStamp);
    }
  });

  // ---- Drawing ----
  const path = (pts: ArrayLike<number>, p: Panel) => {
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += 2) {
      const [px, py] = toPx(p, pts[i], pts[i + 1]);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  };
  const drawDrum = (d: Installed, p: Panel, t: number, dpr: number) => {
    const level = visual.coefficients(d.id, t, d.disp);
    d.field.set(d.disp);
    gl.viewport(Math.round(p.x * dpr), Math.round((cssH - p.y - p.h) * dpr), Math.round(p.w * dpr), Math.round(p.h * dpr));
    const vp = viewProj(p);
    d.renderer.draw(vp, d.disp, d.field, { height: 0.12 * d.renderer.radius, lineHalfWidth: 0.85 * dpr, lineGain: Math.min(1, level / 0.03), tint: 0.4 });
    d.renderer.drawRim(vp, { viewport: [Math.round(p.w * dpr), Math.round(p.h * dpr)], halfWidth: 1.0 * dpr, color: [0.42, 0.6, 0.85], depthBias: 2e-4 });
  };
  const label = (text: string, p: Panel, color = '#8fa3bf') => {
    ctx.font = '13px ui-monospace, Consolas, monospace';
    ctx.fillStyle = color;
    ctx.fillText(text, p.x + p.w / 2 - ctx.measureText(text).width / 2, p.y + p.h - 18);
  };
  const glow = (o: ArrayLike<number>, p: Panel) => {
    ctx.strokeStyle = 'rgba(140, 220, 255, 0.95)';
    ctx.lineWidth = 2;
    ctx.shadowColor = 'rgba(120, 200, 255, 0.9)';
    ctx.shadowBlur = 12;
    path(o, p);
    ctx.stroke();
    ctx.shadowBlur = 0;
  };
  let lastFrame = 0;
  // The frame loop always reschedules itself; an exception is recorded (window.__mystery.drawErrors) instead of
  // silently ending the animation.
  const draw = (now: number) => {
    try {
      drawFrame(now);
    } catch (err) {
      state.drawErrors.push(String(err instanceof Error ? (err.stack ?? err.message) : err));
    }
    requestAnimationFrame(draw);
  };
  const drawFrame = (now: number) => {
    if (state.solving && lastFrame) state.solve?.frameIntervals.push(now - lastFrame);
    lastFrame = now;
    const dpr = window.devicePixelRatio || 1;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0.02, 0.027, 0.043, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.lineJoin = 'round';
    const t = audio.audioTimeAt(now);
    if (state.mode === 'mystery') {
      // Pad.
      const p = panels[0];
      const R = 0.38 * Math.min(p.w, p.h);
      const cx = p.x + p.w / 2;
      const cy = p.y + p.h / 2;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
      g.addColorStop(0, 'rgba(40, 60, 90, 0.35)');
      g.addColorStop(1, 'rgba(20, 30, 50, 0.15)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, 2 * Math.PI);
      ctx.fill();
      ctx.strokeStyle = 'rgba(120, 160, 210, 0.35)';
      ctx.setLineDash([4, 6]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = '600 48px ui-monospace, Consolas, monospace';
      ctx.fillStyle = 'rgba(140, 170, 210, 0.25)';
      ctx.fillText('?', cx - 14, cy + 16);
      while (ripples.length && now - ripples[0].t > 900) ripples.shift();
      for (const r of ripples) {
        const a = 1 - (now - r.t) / 900;
        ctx.strokeStyle = `rgba(140, 220, 255, ${0.6 * a})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(r.x, r.y, 8 + 60 * (1 - a), 0, 2 * Math.PI);
        ctx.stroke();
      }
      label(hidden?.drum ? 'mystery drum: tap to listen' : 'tuning...', p);
      const q = panels[1];
      if (cands) {
        // Candidates side by side.
        cands.forEach((c, i) => {
          const cp = candPanel(i, cands!.length);
          const d = c.drumId ? drums.get(c.drumId) : undefined;
          if (d) drawDrum(d, cp, t, dpr);
          else glow(c.outline, cp);
          const verdict = c.fits === null ? 'checking...' : c.fits ? 'fits' : 'does not fit';
          label(`${c.label}: ${verdict}${c.shown && c.hidden ? ' (the hidden drum)' : ''}`, cp, c.fits === null ? '#8fa3bf' : c.fits ? '#bfe3c8' : '#e6a99a');
        });
      } else {
        // Answer.
        const d = answer?.drumId ? drums.get(answer.drumId) : undefined;
        if (d) drawDrum(d, q, t, dpr);
        if (answer && !d) {
          glow(currentOutline(now), q);
          ctx.fillStyle = 'rgba(60, 120, 180, 0.12)';
          ctx.fill();
        }
        if (revealed) {
          ctx.strokeStyle = 'rgba(255, 200, 120, 0.95)';
          ctx.lineWidth = 2;
          ctx.setLineDash([7, 6]);
          path(revealed.aligned, q);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        label(answer ? answer.label : 'press solve or investigate', q);
      }
    } else if (replayOn) {
      let allDone = true;
      for (let i = 0; i < 2; i++) {
        const p = panels[i];
        const d = drums.get(i === 0 ? 'gwwA' : 'gwwB');
        const r = replayPolygon(i, now);
        allDone &&= r.done;
        if (d && r.done) drawDrum(d, p, t, dpr);
        else glow(r.poly, p);
        const rr = replay.runs[i];
        const it = r.frame && r.frame.iter ? `${r.frame.phase} iteration ${r.frame.iter}, residual ${r.frame.rms.toExponential(1)}` : 'start';
        label(r.done ? `started near ${rr.from}, settled at ${rr.from}: residual ${rr.rms.toExponential(1)}` : `from jittered ${rr.from}: ${it}`, p, r.done ? '#bfe3c8' : '#8fa3bf');
      }
      if (allDone) void finishReplay();
    }
  };
  requestAnimationFrame(draw);
  state.ready = true;
  await newDrum();
}

main().catch((err) => {
  state.error = String(err);
  document.getElementById('status')!.textContent = `error: ${String(err)}`;
});
