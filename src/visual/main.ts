import { DrumAudio, type StrikeTiming } from '../audio/drumAudio';
import { makeDrumData, modeFrequency } from '../audio/dsp/modal';
import { PointLocator } from '../geom/locator';
import { DrumRenderer } from '../render/drumRenderer';
import { lookAt, multiply, perspective, pickPlane, type Mat4 } from '../render/gl';
import { MAX_MODE_TEXELS } from '../render/shaders';
import { SpectralWorker } from '../spectral/client';
import type { Mesh } from '../spectral/mesh';
import { gwwMesh } from '../spectral/meshgen/gww';
import { rectangleMesh } from '../spectral/meshgen/rectangle';
import { F_VIS, VisualVoices } from './voices';

const NC = 4 * MAX_MODE_TEXELS;
const FOV = (32 * Math.PI) / 180;
const ELEVATION = (58 * Math.PI) / 180;

interface Drum {
  id: string;
  label: string;
  mesh: Mesh;
  renderer: DrumRenderer;
  locator: PointLocator;
  f1: number;
  disp: Float32Array;
  field: Float32Array;
  viewProj: Mat4;
  viewport: [number, number, number, number]; // device px, origin bottom-left
}

const PRESETS: Record<string, string[]> = { square: ['square'], gww: ['gwwA', 'gwwB'] };

const state = {
  ready: false,
  error: '',
  renderer: '',
  taps: [] as StrikeTiming[],
  frameMs: [] as number[], // main-thread work per frame
  intervals: [] as number[], // requestAnimationFrame spacing
  sent: 0,
  missed: 0,
};
(window as unknown as { __visual: typeof state }).__visual = state;
const keep = <T,>(a: T[], x: T) => {
  a.push(x);
  if (a.length > 1200) a.shift();
};

function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]);
}

async function main(): Promise<void> {
  const canvas = document.getElementById('gl') as HTMLCanvasElement;
  const gl = canvas.getContext('webgl2', { antialias: true, powerPreference: 'high-performance' });
  if (!gl) throw new Error('WebGL2 is not available');
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  state.renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));

  const audio = await DrumAudio.create();
  const visual = new VisualVoices(audio.ctx.sampleRate);
  audio.onStarted = (s) => visual.started(s);
  audio.onTiming = (t) => keep(state.taps, t);

  // Same three meshes for solver, sound and picture. GWW drums share one reference mesh (exactly isospectral).
  const solver = new SpectralWorker();
  const drums = new Map<string, Drum>();
  for (const [id, label, mesh] of [
    ['square', 'square', rectangleMesh(1, 1, 54, 54)],
    ['gwwA', 'GWW drum A', gwwMesh('A', 28)],
    ['gwwB', 'GWW drum B', gwwMesh('B', 28)],
  ] as const) {
    const s = await solver.solve(mesh, { nev: 40 });
    const data = makeDrumData(s.values, s.modes, s.nVertices);
    audio.loadDrum(id, data);
    visual.loadDrum(id, data);
    const renderer = new DrumRenderer(gl, mesh, data);
    drums.set(id, { id, label, mesh, renderer, locator: new PointLocator(mesh), f1: modeFrequency(s.values[0]), disp: new Float32Array(NC), field: new Float32Array(NC), viewProj: new Float32Array(16), viewport: [0, 0, 1, 1] });
  }
  solver.terminate();

  let preset = 'square';
  let view: 'live' | 'mode' = 'live';
  const modeInput = document.getElementById('mode') as HTMLInputElement;
  const contact = document.getElementById('contact') as HTMLInputElement;
  const shown = () => PRESETS[preset].map((id) => drums.get(id)!);

  const layout = () => {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(canvas.clientWidth * dpr);
    canvas.height = Math.round(canvas.clientHeight * dpr);
    const list = shown();
    const R = Math.max(...list.map((d) => d.renderer.radius)); // one scale for all drums on screen: size counts
    const w = canvas.width / list.length;
    list.forEach((d, i) => {
      d.viewport = [Math.round(i * w), 0, Math.round(w), canvas.height];
      const aspect = w / canvas.height;
      const fit = Math.min(1, aspect);
      const dist = (1.08 * R) / Math.tan(FOV / 2) / fit;
      const [cx, cy] = d.renderer.center;
      const eye = [cx, cy - dist * Math.cos(ELEVATION), dist * Math.sin(ELEVATION)];
      d.viewProj = multiply(perspective(FOV, aspect, dist / 20, dist * 4), lookAt(eye, [cx, cy, 0], [0, 0, 1]));
    });
    document.getElementById('labels')!.innerHTML = list.map((d) => `<div>${d.label} &middot; f1 ${d.f1.toFixed(1)} Hz</div>`).join('');
  };

  const setButtons = () => {
    for (const p of Object.keys(PRESETS)) document.getElementById(`p-${p}`)!.classList.toggle('on', p === preset);
    document.getElementById('v-live')!.classList.toggle('on', view === 'live');
    document.getElementById('v-mode')!.classList.toggle('on', view === 'mode');
    document.getElementById('mode-ctl')!.hidden = view !== 'mode';
  };
  for (const p of Object.keys(PRESETS)) {
    document.getElementById(`p-${p}`)!.onclick = () => {
      preset = p;
      setButtons();
      layout();
    };
  }
  document.getElementById('v-live')!.onclick = () => {
    view = 'live';
    setButtons();
  };
  document.getElementById('v-mode')!.onclick = () => {
    view = 'mode';
    setButtons();
  };
  const applyContact = () => {
    const p = { contactMs: 0.25 * 24 ** Number(contact.value) };
    audio.setParams(p);
    visual.setParams(p, audio.ctx.currentTime);
  };
  contact.oninput = applyContact;
  applyContact();
  window.addEventListener('resize', layout);
  setButtons();
  layout();

  canvas.addEventListener('pointerdown', (ev) => {
    const dpr = window.devicePixelRatio || 1;
    const r = canvas.getBoundingClientRect();
    const x = (ev.clientX - r.left) * dpr;
    const y = canvas.height - (ev.clientY - r.top) * dpr;
    const d = shown().find((q) => x >= q.viewport[0] && x < q.viewport[0] + q.viewport[2]);
    if (!d) return;
    const ndcX = ((x - d.viewport[0]) / d.viewport[2]) * 2 - 1;
    const ndcY = ((y - d.viewport[1]) / d.viewport[3]) * 2 - 1;
    const p = pickPlane(d.viewProj, ndcX, ndcY);
    const hit = p && d.locator.locate(p[0], p[1]);
    if (!hit) {
      state.missed++;
      return;
    }
    state.sent++;
    const velocity = ev.pressure > 0 && ev.pressure !== 0.5 ? Math.min(1, 0.3 + ev.pressure) : 0.9;
    const id = state.sent;
    visual.prepare(id, d.id, hit.vertices, hit.weights, velocity);
    audio.strike(d.id, hit, velocity, ev.timeStamp, id);
  });

  const status = document.getElementById('status')!;
  let lastStatus = 0;
  let lastFrame = 0;
  const frame = (now: number) => {
    const t0 = performance.now();
    if (lastFrame) keep(state.intervals, now - lastFrame);
    lastFrame = now;
    const t = audio.audioTimeAt(now); // audio-clock time of the sample being heard now
    const dpr = window.devicePixelRatio || 1;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0.02, 0.027, 0.043, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    const n = Number(modeInput.value) - 1;
    for (const d of shown()) {
      gl.viewport(...d.viewport);
      let lineGain = 1;
      let height = 0.12 * d.renderer.radius;
      if (view === 'live') {
        const level = visual.coefficients(d.id, t, d.disp);
        d.field.set(d.disp);
        lineGain = Math.min(1, level / 0.03);
      } else {
        // Static nodal pattern of mode n; the surface swings at the mode's dilated frequency.
        d.disp.fill(0);
        d.field.fill(0);
        const fv = (F_VIS * modeFrequency(d.renderer.data.lambdas[n])) / d.f1;
        d.disp[n] = Math.sin(2 * Math.PI * fv * (now / 1000)) / d.renderer.modeMax[n];
        height = 0.2 * d.renderer.radius;
        d.field[n] = 1;
      }
      d.renderer.draw(d.viewProj, d.disp, d.field, { height, lineHalfWidth: 0.85 * dpr, lineGain, tint: view === 'live' ? 0.4 : 1 });
    }
    keep(state.frameMs, performance.now() - t0);
    if (now - lastStatus > 500) {
      lastStatus = now;
      const f = drums.get(shown()[0].id)!;
      document.getElementById('mode-val')!.textContent = `${n + 1}: ${modeFrequency(f.renderer.data.lambdas[n]).toFixed(1)} Hz`;
      const taps = state.taps;
      const gated = taps.map((x) => x.tapToRenderMs + x.baseLatencyMs);
      status.textContent =
        `${state.renderer} | frame interval median ${median(state.intervals.slice(-120)).toFixed(2)} ms, main-thread work median ${median(state.frameMs.slice(-120)).toFixed(2)} ms` +
        ` | voices ${visual.voiceCount} | taps ${taps.length}${taps.length ? `, tap to sound excl. device output median ${median(gated).toFixed(1)} ms` : ''}`;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  state.ready = true;
}

main().catch((err) => {
  state.error = String(err);
  document.getElementById('status')!.textContent = `error: ${String(err)}`;
});
