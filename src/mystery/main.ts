import { DrumAudio, type StrikeTiming } from '../audio/drumAudio';
import { makeDrumData, modeFrequency, type DrumData } from '../audio/dsp/modal';
import { DrumJobs } from '../draw/jobs';
import { PointLocator } from '../geom/locator';
import { InverseSolver } from '../inverse/client';
import { nearCircle, type Progress } from '../inverse/search';
import { shapeError } from '../inverse/shapeError';
import { SmoothShape } from '../inverse/smoothShape';
import { DrumRenderer, prepareRenderer } from '../render/drumRenderer';
import { ortho, type Mat4 } from '../render/gl';
import { MAX_MODE_TEXELS } from '../render/shaders';
import type { Mesh } from '../spectral/mesh';
import { mulberry32 } from '../spectral/rng';
import { VisualVoices } from '../visual/voices';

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

  const drums = new Map<string, Installed>();
  const install = async (id: string, polygon: Float64Array, sharpCorners: 'clip' | 'ear' = 'clip'): Promise<Installed> => {
    const r = await jobs.run('fine', polygon, 40, 1, sharpCorners);
    if (!r.ok) throw new Error(`could not mesh ${id}: ${r.detail}`);
    const mesh = { vertices: r.vertices, triangles: r.triangles };
    const data = makeDrumData(r.values, r.modes, r.nVertices);
    audio.loadDrum(id, data);
    visual.loadDrum(id, data);
    drums.get(id)?.renderer.dispose();
    const d: Installed = { id, mesh, data, renderer: new DrumRenderer(gl, mesh, data), locator: new PointLocator(mesh), f1: modeFrequency(r.values[0]), disp: new Float32Array(NC), field: new Float32Array(NC) };
    drums.set(id, d);
    return d;
  };
  const strike = (d: Installed, X: number, Y: number, ev: PointerEvent): boolean => {
    const hit = d.locator.locate(X, Y);
    if (!hit) return false;
    state.sent++;
    visual.prepare(state.sent, d.id, hit.vertices, hit.weights, 0.9);
    audio.strike(d.id, hit, 0.9, ev.timeStamp, state.sent);
    return true;
  };

  // ---- Mystery drum ----
  let seed = Number(new URLSearchParams(location.search).get('seed') ?? Date.now() % 100000);
  let hidden: { shape: SmoothShape; outline: Float64Array; drum: Installed | null; t: Float64Array | null } | null = null;
  let answer: { prev: Float64Array; next: Float64Array; at: number; final: boolean; outline: Float64Array; drumId: string | null } | null = null;
  let revealed: { aligned: Float64Array; error: number } | null = null;
  let handle: ReturnType<InverseSolver['start']> | null = null;
  const ripples: { x: number; y: number; t: number }[] = [];
  const solveBtn = document.getElementById('solve') as HTMLButtonElement;
  const revealBtn = document.getElementById('reveal') as HTMLButtonElement;

  const newDrum = async () => {
    handle?.cancel();
    state.solving = false;
    state.solve = null;
    state.hiddenReady = false;
    answer = null;
    revealed = null;
    revealBtn.disabled = true;
    solveBtn.disabled = true;
    for (const id of ['answer']) {
      drums.get(id)?.renderer.dispose();
      drums.delete(id);
    }
    // K = 3, moderate amplitude, size for f_1 around 100 to 200 Hz.
    const rnd = mulberry32(seed++);
    const params = [Math.log(0.75 + 0.2 * rnd())];
    for (let k = 1; k <= 3; k++) params.push(((2 * rnd() - 1) * 0.25) / k, ((2 * rnd() - 1) * 0.25) / k);
    const shape = SmoothShape.create(3, params);
    const outline = shape.outline(256);
    hidden = { shape, outline, drum: null, t: null };
    status.textContent = 'tuning a hidden drum...';
    const d = await install('mystery', outline);
    if (hidden?.outline !== outline) return;
    hidden.drum = d;
    hidden.t = d.data.lambdas;
    state.hiddenReady = true;
    solveBtn.disabled = false;
    status.textContent = `a hidden drum (f1 ${d.f1.toFixed(1)} Hz). Tap the pad on the left to hear it, then press solve.`;
  };

  const solve = () => {
    if (!hidden?.t || state.solving) return;
    const t = hidden.t;
    revealed = null;
    revealBtn.disabled = true;
    const rnd = mulberry32(seed * 7 + 1);
    const init = nearCircle(t[0], 6, rnd);
    const first = SmoothShape.create(6, init.kind === 'smooth' ? init.params : []).outline(256);
    answer = { prev: first, next: first, at: performance.now(), final: false, outline: first, drumId: null };
    frame(panels[1], 0, 0, 1.3 * radiusOf(hidden.outline, [0, 0]));
    const t0 = performance.now();
    state.solving = true;
    state.solve = { ms: 0, rms: NaN, events: 0, iterations: 0, frameIntervals: [], shapeError: null };
    solveBtn.disabled = true;
    handle = solver.start({ target: t }, [init], (p: Progress) => {
      if (!answer) return;
      answer.prev = currentOutline(performance.now());
      answer.next = p.outline;
      answer.at = performance.now();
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
        answer.prev = currentOutline(performance.now());
        answer.next = best.outline;
        answer.at = performance.now();
        answer.final = true;
        answer.outline = best.outline;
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

  const reveal = () => {
    if (!hidden || !answer?.final) return;
    const a = shapeError(answer.outline, hidden.outline);
    revealed = { aligned: a.aligned, error: a.error };
    state.solve!.shapeError = a.error;
    status.textContent = `the true outline (dashed), best aligned over rotation, translation and reflection: area mismatch ${(100 * a.error).toFixed(2)}%`;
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

  // ---- GWW demonstration (recorded runs) ----
  let replay: GwwReplay | null = null;
  let gwwStart = 0;
  const FRAME_MS = 220;
  const startReplay = async () => {
    replay ??= (await (await fetch('/replays/gww.json')).json()) as GwwReplay;
    state.gwwDone = false;
    for (const id of ['gwwA', 'gwwB']) {
      drums.get(id)?.renderer.dispose();
      drums.delete(id);
    }
    replay.runs.forEach((r, i) => {
      const c = centroid(r.final);
      frame(panels[i], c[0], c[1], 1.15 * radiusOf(r.final, c));
    });
    gwwStart = performance.now();
    status.textContent = 'both searches chase the spectrum of drum B (first 20 eigenvalues)';
  };
  const replayPolygon = (i: number, now: number): { poly: Float64Array; frame: GwwReplay['runs'][0]['frames'][0] | null; done: boolean } => {
    const r = replay!.runs[i];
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
    if (!replay || state.gwwDone) return;
    state.gwwDone = true;
    const lines = ['     target B   found from A   found from B'];
    for (let n = 0; n < 8; n++) lines.push(`${String(n + 1).padStart(2)}   ${replay.target[n].toFixed(4).padStart(8)}   ${replay.runs[0].lambdas[n].toFixed(4).padStart(12)}   ${replay.runs[1].lambdas[n].toFixed(4).padStart(12)}`);
    status.textContent =
      `Left: started near A, landed on A (${(100 * replay.runs[0].shapeErrorA).toFixed(3)}% from A, ${(100 * replay.runs[0].shapeErrorB).toFixed(0)}% from B). ` +
      `Right: started near B, landed on B. Same spectrum, two shapes. Tap both.\n${lines.join('\n')}`;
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
    if (m === 'gww') void startReplay();
    else if (hidden) frame(panels[1], 0, 0, 1.3 * radiusOf(hidden.outline, [0, 0]));
  };
  document.getElementById('m-mystery')!.onclick = () => setMode('mystery');
  document.getElementById('m-gww')!.onclick = () => setMode('gww');
  document.getElementById('new')!.onclick = () => void newDrum();
  document.getElementById('replay')!.onclick = () => void startReplay();
  solveBtn.onclick = solve;
  revealBtn.onclick = reveal;

  canvas.addEventListener('pointerdown', (ev) => {
    if (audio.ctx.state !== 'running') void audio.ctx.resume();
    const r = canvas.getBoundingClientRect();
    const x = ev.clientX - r.left;
    const y = ev.clientY - r.top;
    const pi = x < cssW / 2 ? 0 : 1;
    const p = panels[pi];
    if (state.mode === 'mystery') {
      if (pi === 0 && hidden?.drum) {
        // Pad: the point at (rho, theta) of the pad circle is struck at rho r(theta) on the hidden drum.
        const R = 0.38 * Math.min(p.w, p.h);
        const dx = x - p.x - p.w / 2;
        const dy = -(y - p.y - p.h / 2);
        const rho = Math.hypot(dx, dy) / R;
        if (rho > 1) return;
        const th = Math.atan2(dy, dx);
        const rr = 0.97 * rho * hidden.shape.radius(th);
        if (strike(hidden.drum, rr * Math.cos(th), rr * Math.sin(th), ev)) ripples.push({ x, y, t: performance.now() });
      } else if (pi === 1 && answer?.drumId) {
        const d = drums.get(answer.drumId);
        if (d) strike(d, ...toWorld(p, x, y), ev);
      }
    } else {
      const d = drums.get(pi === 0 ? 'gwwA' : 'gwwB');
      if (d) strike(d, ...toWorld(p, x, y), ev);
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
      // Answer.
      const q = panels[1];
      const d = answer?.drumId ? drums.get(answer.drumId) : undefined;
      if (d) drawDrum(d, q, t, dpr);
      if (answer && !d) {
        const o = currentOutline(now);
        ctx.strokeStyle = 'rgba(140, 220, 255, 0.95)';
        ctx.lineWidth = 2;
        ctx.shadowColor = 'rgba(120, 200, 255, 0.9)';
        ctx.shadowBlur = 12;
        path(o, q);
        ctx.stroke();
        ctx.shadowBlur = 0;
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
      label(answer ? (answer.final ? 'answer: tap to compare' : 'listening for the shape...') : 'press solve', q);
    } else if (replay) {
      let allDone = true;
      for (let i = 0; i < 2; i++) {
        const p = panels[i];
        const d = drums.get(i === 0 ? 'gwwA' : 'gwwB');
        const r = replayPolygon(i, now);
        allDone &&= r.done;
        if (d && r.done) drawDrum(d, p, t, dpr);
        else {
          ctx.strokeStyle = 'rgba(140, 220, 255, 0.95)';
          ctx.lineWidth = 2;
          ctx.shadowColor = 'rgba(120, 200, 255, 0.9)';
          ctx.shadowBlur = 12;
          path(r.poly, p);
          ctx.stroke();
          ctx.shadowBlur = 0;
        }
        const run = replay.runs[i];
        const it = r.frame && r.frame.iter ? `${r.frame.phase} iteration ${r.frame.iter}, residual ${r.frame.rms.toExponential(1)}` : 'start';
        label(r.done ? `started near ${run.from}, found ${run.from}: residual ${run.rms.toExponential(1)}` : `from jittered ${run.from}: ${it}`, p, r.done ? '#bfe3c8' : '#8fa3bf');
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
