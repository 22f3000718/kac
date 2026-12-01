import { DrumAudio, type StrikeTiming } from '../audio/drumAudio';
import { makeDrumData, modeFrequency, type DrumData } from '../audio/dsp/modal';
import { PointLocator } from '../geom/locator';
import { DrumRenderer, prepareRenderer } from '../render/drumRenderer';
import { ortho, type Mat4 } from '../render/gl';
import { MAX_MODE_TEXELS } from '../render/shaders';
import type { Mesh } from '../spectral/mesh';
import { VisualVoices } from '../visual/voices';
import { alignSigns } from './align';
import type { Level } from './drum';
import { Cancelled, DrumJobs } from './jobs';
import type { DrumJobDone } from './protocol';
import { PX_PER_UNIT, REJECT_MESSAGES, strokeToShape, type RejectReason } from './stroke';

const NC = 4 * MAX_MODE_TEXELS;

interface Installed {
  level: Level;
  mesh: Mesh;
  data: DrumData;
  renderer: DrumRenderer;
  locator: PointLocator;
  f1: number;
}

interface Run {
  gen: number;
  outcome: 'pending' | 'drum' | RejectReason | 'cancelled' | 'error';
  coarseMs: number | null; // stroke end -> coarse drum playable
  fineMs: number | null; // stroke end -> fine drum swapped in
  coarseVertices: number;
  stages: { shapeMs: number; coarseMeshMs: number; coarseSolveMs: number; coarseInstallMs: number };
  fineVertices: number;
  f1Coarse: number;
  f1Fine: number;
  flipped: number;
  detail: string;
}

const state = {
  ready: false,
  error: '',
  runs: [] as Run[],
  taps: [] as StrikeTiming[],
  frameMs: [] as number[],
  sent: 0,
  drum: '' as string,
  level: '' as string,
};
(window as unknown as { __draw: typeof state }).__draw = state;

async function main(): Promise<void> {
  const canvas = document.getElementById('gl') as HTMLCanvasElement;
  const ink = document.getElementById('ink') as HTMLCanvasElement;
  const ctx2d = ink.getContext('2d')!;
  const gl = canvas.getContext('webgl2', { antialias: true, powerPreference: 'high-performance' });
  if (!gl) throw new Error('WebGL2 is not available');
  const status = document.getElementById('status')!;
  prepareRenderer(gl);
  strokeToShape([0, 0, 100, 0, 100, 100, 0, 100, 0, 0]); // compiles the outline pipeline

  const audio = await DrumAudio.create();
  const visual = new VisualVoices(audio.ctx.sampleRate);
  audio.onStarted = (s) => visual.started(s);
  audio.onTiming = (t) => state.taps.push(t);
  const contact = document.getElementById('contact') as HTMLInputElement;
  const applyContact = () => {
    const p = { contactMs: 0.25 * 24 ** Number(contact.value) };
    audio.setParams(p);
    visual.setParams(p, audio.ctx.currentTime);
  };
  contact.oninput = applyContact;
  applyContact();

  const jobs = new DrumJobs();
  let gen = 0;
  let drumId = '';
  let current: Installed | null = null;
  const disp = new Float32Array(NC);
  const field = new Float32Array(NC);

  // World = CSS px / PX_PER_UNIT with y up, origin at the canvas's top-left corner.
  let viewProj: Mat4 = new Float32Array(16);
  let cssW = 1;
  let cssH = 1;
  const layout = () => {
    const dpr = window.devicePixelRatio || 1;
    cssW = canvas.clientWidth;
    cssH = canvas.clientHeight;
    for (const c of [canvas, ink]) {
      c.width = Math.round(cssW * dpr);
      c.height = Math.round(cssH * dpr);
    }
    viewProj = ortho(0, cssW / PX_PER_UNIT, -cssH / PX_PER_UNIT, 0, -10, 10);
  };
  window.addEventListener('resize', layout);
  layout();

  // Ink: the stroke being drawn, the outline while it solves, and rejection messages.
  let stroke: number[] = [];
  let drawing = false;
  let outline: Float64Array | null = null;
  let message: { text: string; x: number; y: number; until: number; pts: number[] } | null = null;
  const drawInk = (now: number) => {
    const dpr = window.devicePixelRatio || 1;
    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx2d.clearRect(0, 0, cssW, cssH);
    ctx2d.lineJoin = 'round';
    ctx2d.lineCap = 'round';
    const path = (pts: ArrayLike<number>, close: boolean, toPx: (i: number) => [number, number]) => {
      ctx2d.beginPath();
      for (let i = 0; i < pts.length / 2; i++) {
        const [x, y] = toPx(i);
        if (i === 0) ctx2d.moveTo(x, y);
        else ctx2d.lineTo(x, y);
      }
      if (close) ctx2d.closePath();
      ctx2d.stroke();
    };
    if (drawing && stroke.length >= 4) {
      ctx2d.strokeStyle = 'rgba(140, 220, 255, 0.9)';
      ctx2d.lineWidth = 2;
      ctx2d.shadowColor = 'rgba(120, 200, 255, 0.8)';
      ctx2d.shadowBlur = 8;
      path(stroke, false, (i) => [stroke[2 * i], stroke[2 * i + 1]]);
      ctx2d.shadowBlur = 0;
    }
    if (outline && !current) {
      const o = outline;
      ctx2d.strokeStyle = 'rgba(140, 200, 255, 0.55)';
      ctx2d.lineWidth = 1.5;
      ctx2d.setLineDash([6, 6]);
      path(o, true, (i) => [o[2 * i] * PX_PER_UNIT, -o[2 * i + 1] * PX_PER_UNIT]);
      ctx2d.setLineDash([]);
    }
    if (message && now < message.until) {
      const a = Math.min(1, (message.until - now) / 600);
      const m = message;
      ctx2d.strokeStyle = `rgba(255, 110, 120, ${0.7 * a})`;
      ctx2d.lineWidth = 2;
      if (m.pts.length >= 4) path(m.pts, false, (i) => [m.pts[2 * i], m.pts[2 * i + 1]]);
      ctx2d.font = '600 15px ui-monospace, Consolas, monospace';
      const w = ctx2d.measureText(m.text).width;
      const x = Math.min(Math.max(12, m.x - w / 2), cssW - w - 12);
      const y = Math.min(Math.max(28, m.y), cssH - 16);
      ctx2d.fillStyle = `rgba(20, 8, 12, ${0.85 * a})`;
      ctx2d.fillRect(x - 10, y - 20, w + 20, 30);
      ctx2d.fillStyle = `rgba(255, 150, 160, ${a})`;
      ctx2d.fillText(m.text, x, y);
    } else message = null;
  };

  const reject = (reason: RejectReason, pts: number[]) => {
    let cx = cssW / 2;
    let cy = cssH / 2;
    if (pts.length >= 2) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let i = 0; i < pts.length; i += 2) {
        if (!Number.isFinite(pts[i]) || !Number.isFinite(pts[i + 1])) continue;
        x0 = Math.min(x0, pts[i]);
        x1 = Math.max(x1, pts[i]);
        y0 = Math.min(y0, pts[i + 1]);
        y1 = Math.max(y1, pts[i + 1]);
      }
      cx = (x0 + x1) / 2;
      cy = y1 + 34;
    }
    message = { text: REJECT_MESSAGES[reason], x: cx, y: cy, until: performance.now() + 3500, pts };
  };

  const install = (r: DrumJobDone, id: string): Installed => {
    const mesh = { vertices: r.vertices, triangles: r.triangles };
    const data = makeDrumData(r.values, r.modes, r.nVertices);
    let flipped = 0;
    if (current && r.level === 'fine' && current.level === 'coarse') flipped = alignSigns(data, mesh, current.data, current.locator);
    audio.loadDrum(id, data); // strikes from now on use these modes; ringing voices keep theirs
    visual.loadDrum(id, data);
    const renderer = new DrumRenderer(gl, mesh, data);
    current?.renderer.dispose();
    const inst: Installed = { level: r.level, mesh, data, renderer, locator: new PointLocator(mesh), f1: modeFrequency(r.values[0]) };
    current = inst;
    state.drum = id;
    state.level = r.level;
    const run = state.runs[state.runs.length - 1];
    if (run) run.flipped += flipped;
    return inst;
  };

  const solve = async (polygon: Float64Array, t0: number, run: Run) => {
    const myGen = run.gen;
    const id = `drawn-${myGen}`;
    const prevId = drumId;
    const coarseJob = jobs.run('coarse', polygon);
    const fineJob = jobs.run('fine', polygon);
    let coarseDone = false;
    const onResult = (level: Level) => (r: Awaited<typeof coarseJob>) => {
      if (myGen !== gen) return;
      if (!r.ok) {
        if (level === 'coarse' || !coarseDone) {
          run.outcome = r.reason === 'thin' ? 'thin' : 'error';
          run.detail = r.detail;
          outline = null;
          jobs.cancel();
          if (r.reason === 'thin') reject('thin', stroke);
          else status.textContent = `error: ${r.detail}`;
        }
        return;
      }
      if (level === 'coarse' && current?.level === 'fine' && drumId === id) return; // fine arrived first
      if (drumId !== id) {
        current?.renderer.dispose();
        current = null;
      }
      const ti = performance.now();
      const inst = install(r, id);
      if (level === 'coarse') Object.assign(run.stages, { coarseMeshMs: r.meshMs, coarseSolveMs: r.solveMs, coarseInstallMs: performance.now() - ti });
      if (drumId !== id) {
        drumId = id;
        if (prevId) {
          audio.unloadDrum(prevId);
          visual.unloadDrum(prevId);
        }
      }
      const ms = performance.now() - t0;
      if (level === 'coarse') {
        coarseDone = true;
        run.coarseMs = ms;
        run.coarseVertices = r.nVertices;
        run.f1Coarse = inst.f1;
      } else {
        coarseDone = true;
        run.fineMs = ms;
        run.fineVertices = r.nVertices;
        run.f1Fine = inst.f1;
      }
      run.outcome = 'drum';
      outline = null;
    };
    const swallow = (e: unknown) => {
      if (!(e instanceof Cancelled)) {
        run.outcome = 'error';
        run.detail = String(e);
      }
    };
    await Promise.all([coarseJob.then(onResult('coarse')).catch(swallow), fineJob.then(onResult('fine')).catch(swallow)]);
  };

  const toLocal = (ev: PointerEvent): [number, number] => {
    const r = canvas.getBoundingClientRect();
    return [ev.clientX - r.left, ev.clientY - r.top];
  };

  canvas.addEventListener('pointerdown', (ev) => {
    const [x, y] = toLocal(ev);
    const hit = current?.locator.locate(x / PX_PER_UNIT, -y / PX_PER_UNIT);
    if (current && hit) {
      state.sent++;
      const velocity = ev.pressure > 0 && ev.pressure !== 0.5 ? Math.min(1, 0.3 + ev.pressure) : 0.9;
      visual.prepare(state.sent, drumId, hit.vertices, hit.weights, velocity);
      audio.strike(drumId, hit, velocity, ev.timeStamp, state.sent);
      return;
    }
    // A new stroke: stop any solve in progress.
    gen++;
    const cancelled = jobs.cancel();
    const last = state.runs[state.runs.length - 1];
    if (cancelled && last?.outcome === 'pending') last.outcome = 'cancelled';
    if (audio.ctx.state !== 'running') void audio.ctx.resume();
    canvas.setPointerCapture(ev.pointerId);
    drawing = true;
    stroke = [x, y];
    message = null;
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!drawing) return;
    const r = canvas.getBoundingClientRect();
    for (const e of ev.getCoalescedEvents?.() ?? [ev]) stroke.push(e.clientX - r.left, e.clientY - r.top);
  });
  const finish = (ev: PointerEvent) => {
    if (!drawing) return;
    drawing = false;
    const t0 = ev.timeStamp;
    const pts = stroke;
    const shape = strokeToShape(pts);
    const run: Run = { gen, outcome: 'pending', coarseMs: null, fineMs: null, coarseVertices: 0, fineVertices: 0, f1Coarse: 0, f1Fine: 0, flipped: 0, detail: '', stages: { shapeMs: performance.now() - t0, coarseMeshMs: 0, coarseSolveMs: 0, coarseInstallMs: 0 } };
    state.runs.push(run);
    if (!shape.ok) {
      run.outcome = shape.reason;
      run.detail = shape.detail;
      reject(shape.reason, pts);
      return;
    }
    outline = shape.polygon;
    void solve(shape.polygon, t0, run);
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', finish);
  document.getElementById('clear')!.onclick = () => {
    gen++;
    jobs.cancel();
    current?.renderer.dispose();
    current = null;
    if (drumId) {
      audio.unloadDrum(drumId);
      visual.unloadDrum(drumId);
    }
    drumId = '';
    state.drum = '';
    outline = null;
  };

  let lastStatus = 0;
  let lastPrune = 0;
  const frame = (now: number) => {
    const t0 = performance.now();
    const dpr = window.devicePixelRatio || 1;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0.02, 0.027, 0.043, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    const t = audio.audioTimeAt(now);
    if (now - lastPrune > 250) {
      lastPrune = now;
      visual.prune(t);
    }
    if (current) {
      const level = visual.coefficients(drumId, t, disp);
      field.set(disp);
      current.renderer.draw(viewProj, disp, field, { height: 0.12 * current.renderer.radius, lineHalfWidth: 0.85 * dpr, lineGain: Math.min(1, level / 0.03), tint: 0.4 });
      current.renderer.drawRim(viewProj, { viewport: [canvas.width, canvas.height], halfWidth: 1.0 * dpr, color: [0.42, 0.6, 0.85], depthBias: 2e-4 });
    }
    drawInk(now);
    state.frameMs.push(performance.now() - t0);
    if (state.frameMs.length > 1200) state.frameMs.shift();
    if (now - lastStatus > 300) {
      lastStatus = now;
      const run = state.runs[state.runs.length - 1];
      const parts: string[] = [];
      if (current) parts.push(`f1 ${current.f1.toFixed(1)} Hz, ${current.level} mesh ${current.data.nVertices} vertices`);
      if (run?.coarseMs != null) parts.push(`stroke end to playable ${run.coarseMs.toFixed(0)} ms`);
      if (run?.fineMs != null) parts.push(`fine swap ${run.fineMs.toFixed(0)} ms`);
      else if (run?.outcome === 'drum' || run?.outcome === 'pending') parts.push('refining...');
      parts.push(`voices ${visual.voiceCount}`);
      status.textContent = parts.join(' | ');
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  status.textContent = 'draw a closed shape';
  state.ready = true;
}

main().catch((err) => {
  state.error = String(err);
  document.getElementById('status')!.textContent = `error: ${String(err)}`;
});
