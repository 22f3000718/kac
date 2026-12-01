import { DrumAudio, type StrikeTiming } from '../audio/drumAudio';
import { makeDrumData, modeFrequency } from '../audio/dsp/modal';
import { PointLocator } from '../geom/locator';
import { SpectralWorker } from '../spectral/client';
import type { Mesh } from '../spectral/mesh';
import { diskMesh } from '../spectral/meshgen/disk';
import { rectangleMesh } from '../spectral/meshgen/rectangle';

const GATE_MS = 20;
const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const noteName = (f: number) => {
  const m = Math.round(69 + 12 * Math.log2(f / 440));
  return `${NOTE[m % 12]}${Math.floor(m / 12) - 1}`;
};

interface Pad {
  id: string;
  mesh: Mesh;
  canvas: HTMLCanvasElement;
  toMesh: (px: number, py: number) => [number, number];
  toCanvas: (x: number, y: number) => [number, number];
  ripples: { x: number; y: number; t0: number }[];
  background: HTMLCanvasElement | null; // the static mesh, drawn once
  dirty: boolean;
}

const timings: StrikeTiming[] = [];
const state = { ready: false, taps: timings, error: '', peak: 0, sent: 0, missed: 0 };
(window as unknown as { __audio: typeof state }).__audio = state;

function setupCanvas(canvas: HTMLCanvasElement, mesh: Mesh): Pick<Pad, 'toMesh' | 'toCanvas'> {
  const dpr = window.devicePixelRatio || 1;
  const size = canvas.clientWidth;
  canvas.width = size * dpr;
  canvas.height = size * dpr;
  const v = mesh.vertices;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < v.length; i += 2) {
    x0 = Math.min(x0, v[i]);
    x1 = Math.max(x1, v[i]);
    y0 = Math.min(y0, v[i + 1]);
    y1 = Math.max(y1, v[i + 1]);
  }
  const s = (0.9 * size) / Math.max(x1 - x0, y1 - y0);
  const ox = size / 2 - (s * (x0 + x1)) / 2;
  const oy = size / 2 + (s * (y0 + y1)) / 2;
  return {
    toCanvas: (x, y) => [(ox + s * x) * dpr, (oy - s * y) * dpr],
    toMesh: (px, py) => [(px - ox) / s, (oy - py) / s],
  };
}

function drawMesh(pad: Pad): HTMLCanvasElement {
  const bg = document.createElement('canvas');
  bg.width = pad.canvas.width;
  bg.height = pad.canvas.height;
  const ctx = bg.getContext('2d')!;
  const v = pad.mesh.vertices;
  const t = pad.mesh.triangles;
  ctx.fillStyle = '#161b26';
  ctx.strokeStyle = '#1d2433';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let e = 0; e < t.length; e += 3) {
    const [ax, ay] = pad.toCanvas(v[2 * t[e]], v[2 * t[e] + 1]);
    const [bx, by] = pad.toCanvas(v[2 * t[e + 1]], v[2 * t[e + 1] + 1]);
    const [cx, cy] = pad.toCanvas(v[2 * t[e + 2]], v[2 * t[e + 2] + 1]);
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.lineTo(cx, cy);
    ctx.closePath();
  }
  ctx.fill();
  ctx.stroke();
  return bg;
}

// Redraws only while something moves, so the main thread stays free for input and audio messages.
function draw(pad: Pad, now: number): void {
  if (!pad.dirty && pad.ripples.length === 0) return;
  pad.dirty = pad.ripples.length > 0;
  const ctx = pad.canvas.getContext('2d')!;
  pad.background ??= drawMesh(pad);
  ctx.clearRect(0, 0, pad.canvas.width, pad.canvas.height);
  ctx.drawImage(pad.background, 0, 0);
  pad.ripples = pad.ripples.filter((r) => now - r.t0 < 900);
  for (const r of pad.ripples) {
    const age = (now - r.t0) / 900;
    const [px, py] = pad.toCanvas(r.x, r.y);
    ctx.strokeStyle = `rgba(143, 188, 255, ${1 - age})`;
    ctx.lineWidth = 2 * (window.devicePixelRatio || 1);
    ctx.beginPath();
    ctx.arc(px, py, (4 + 60 * age) * (window.devicePixelRatio || 1), 0, 2 * Math.PI);
    ctx.stroke();
  }
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]);
}

function renderLog(): void {
  const rows = timings
    .slice(-12)
    .reverse()
    .map(
      (t) =>
        `<tr><td>${t.id}</td><td style="text-align:left">${t.drum}</td><td>${t.tapToRenderMs.toFixed(2)}</td><td>${t.baseLatencyMs.toFixed(2)}</td>` +
        `<td>${(t.tapToRenderMs + t.baseLatencyMs).toFixed(2)}</td><td>${t.outputLatencyMs.toFixed(2)}</td><td>${t.tapToHeardMs === null ? 'n/a' : t.tapToHeardMs.toFixed(2)}</td><td>${t.voices}${t.stole ? ' (stole)' : ''}</td></tr>`,
    )
    .join('');
  document.getElementById('log')!.innerHTML =
    `<tr><th>#</th><th style="text-align:left">drum</th><th>tap to render</th><th>+ base</th><th>= excl. output</th><th>output latency</th><th>tap to heard (est.)</th><th>voices</th></tr>${rows}`;
  const gated = timings.map((t) => t.tapToRenderMs + t.baseLatencyMs);
  const med = median(gated);
  const worst = Math.max(...gated);
  const ok = med < GATE_MS;
  document.getElementById('summary')!.innerHTML =
    `<span class="${ok ? 'pass' : 'fail'}">${ok ? 'PASS' : 'FAIL'}</span>: tap to sound excluding device output latency, ` +
    `median ${med.toFixed(2)} ms, worst ${worst.toFixed(2)} ms over ${gated.length} taps (target ${GATE_MS} ms). ` +
    `<span class="dim">tap to render is an upper bound: it includes the worklet's reply message.</span>`;
}

async function main(): Promise<void> {
  const audio = await DrumAudio.create();
  audio.onTiming = (t) => {
    timings.push(t);
    renderLog();
  };
  const contact = document.getElementById('contact') as HTMLInputElement;
  const decay = document.getElementById('decay') as HTMLInputElement;
  const applyParams = () => {
    const contactMs = 0.25 * 24 ** Number(contact.value); // 0.25 ms (hard stick) to 6 ms (soft mallet)
    // Larger slider value, longer ring. The midpoint is close to the defaults (a = 3/s, b = 1.2e-6 s).
    const dampA = 8 / 8 ** Number(decay.value);
    const dampB = 4e-6 / 16 ** Number(decay.value);
    audio.setParams({ contactMs, dampA, dampB });
    document.getElementById('contact-val')!.textContent = `${contactMs.toFixed(2)} ms contact`;
    document.getElementById('decay-val')!.textContent = `T60 of mode 1 ~ ${(Math.log(1000) / (dampA + dampB * (2 * Math.PI * 110) ** 2)).toFixed(2)} s`;
  };
  contact.oninput = applyParams;
  decay.oninput = applyParams;
  applyParams();

  const solver = new SpectralWorker();
  const pads: Pad[] = [];
  for (const [id, mesh] of [
    ['square', rectangleMesh(1, 1, 54, 54)],
    ['disk', diskMesh(1, 31)],
  ] as const) {
    const canvas = document.getElementById(id) as HTMLCanvasElement;
    const spec = await solver.solve(mesh, { nev: 40 });
    const f1 = modeFrequency(spec.values[0]);
    audio.loadDrum(id, makeDrumData(spec.values, spec.modes, spec.nVertices));
    const pad: Pad = { id, mesh, canvas, ripples: [], background: null, dirty: true, ...setupCanvas(canvas, mesh) };
    pads.push(pad);
    const ratios = Array.from(spec.values.slice(1, 6), (l) => Math.sqrt(l / spec.values[0]).toFixed(3)).join(', ');
    document.getElementById(`${id}-cap`)!.textContent = `${id}: ${spec.nVertices} vertices, f1 ${f1.toFixed(2)} Hz (${noteName(f1)}), f_n/f1 = ${ratios}, ...`;
    const locator = new PointLocator(mesh);
    canvas.addEventListener('pointerdown', (ev) => {
      const r = canvas.getBoundingClientRect();
      const [x, y] = pad.toMesh(ev.clientX - r.left, ev.clientY - r.top);
      const hit = locator.locate(x, y);
      if (!hit) {
        state.missed++;
        return;
      }
      state.sent++;
      const velocity = ev.pressure > 0 && ev.pressure !== 0.5 ? Math.min(1, 0.3 + ev.pressure) : 0.9;
      audio.strike(id, hit, velocity, ev.timeStamp);
      pad.ripples.push({ x, y, t0: performance.now() });
    });
  }
  solver.terminate();
  const scope = new Float32Array(audio.analyser.fftSize);
  const frame = (now: number) => {
    for (const p of pads) draw(p, now);
    state.peak = Math.max(state.peak, audio.outputPeak(scope));
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  state.ready = true;
}

main().catch((err) => {
  state.error = String(err);
  document.getElementById('summary')!.innerHTML = `<span class="fail">${String(err)}</span>`;
});
