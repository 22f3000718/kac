import { alignSigns } from '../draw/align';
import type { Level } from '../draw/drum';
import { Cancelled, DrumJobs } from '../draw/jobs';
import type { DrumJobDone } from '../draw/protocol';
import { makeDrumData } from '../audio/dsp/modal';
import { PX_PER_UNIT, REJECT_MESSAGES, strokeToShape, type RejectReason } from '../draw/stroke';
import type { Mat4 } from '../render/gl';
import { CameraRig, project, tilted, topDown, viewProj, withParallax, type Rect } from './camera';
import { COLORS, rgba, type Ctx, type Mode } from './context';
import { velocityOf, type Drum } from './drums';

// Presets in world units around (0, 0), counter-clockwise; placed at the canvas centre.
function preset(name: string): Float64Array {
  const ring = (n: number, r: (th: number) => number) => Float64Array.from({ length: 2 * n }, (_, k) => {
    const th = (2 * Math.PI * (k >> 1)) / n;
    return (k & 1 ? Math.sin(th) : Math.cos(th)) * r(th);
  });
  if (name === 'disk') return ring(96, () => 0.85);
  if (name === 'square') return Float64Array.from([-0.75, -0.75, 0.75, -0.75, 0.75, 0.75, -0.75, 0.75]);
  if (name === 'star') return ring(10, (th) => (Math.round(th / (Math.PI / 5)) % 2 ? 0.6 : 1.05));
  // Guitar body: two bouts of different size and a waist, along y.
  return ring(160, (th) => 0.72 * Math.exp(0.22 * Math.cos(2 * (th - Math.PI / 2)) + 0.12 * Math.cos(th + Math.PI / 2) - 0.1 * Math.cos(4 * (th - Math.PI / 2))));
}

export function createDrawMode(ctx: Ctx): Mode {
  const jobs = new DrumJobs();
  const st = ctx.state.draw;
  let gen = 0;
  let current: { drum: Drum; level: Level } | null = null;
  let rect: Rect = { x: 0, y: 0, w: 1, h: 1 };
  let rig = new CameraRig(topDown({ x: 0, y: 0, w: 1, h: 1 }, PX_PER_UNIT));
  let vp: Mat4 = new Float32Array(16);
  let isTilted = false;
  let rung = false;
  let stroke: number[] = [];
  let drawing = false;
  let outline: Float64Array | null = null;
  let message: { text: string; x: number; y: number; until: number; pts: number[] } | null = null;

  const tiltTo = (now: number) => {
    if (!current) return;
    const r = current.drum.renderer;
    isTilted = true;
    rig.set(tilted(rect, r.center[0], r.center[1], r.radius), 1100, now, ctx.reducedMotion());
  };
  const flatten = (now: number) => {
    isTilted = false;
    rig.set(topDown(rect, PX_PER_UNIT), 350, now, ctx.reducedMotion());
  };

  const reject = (reason: RejectReason, pts: number[]) => {
    let x0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      x0 = Math.min(x0, pts[i]);
      x1 = Math.max(x1, pts[i]);
      y1 = Math.max(y1, pts[i + 1]);
    }
    message = { text: REJECT_MESSAGES[reason], x: Number.isFinite(x0) ? (x0 + x1) / 2 : rect.w / 2, y: Number.isFinite(y1) ? y1 + 34 : rect.h / 2, until: performance.now() + 3500, pts };
  };

  const install = (r: DrumJobDone, id: string, polygon: Float64Array) => {
    const mesh = { vertices: r.vertices, triangles: r.triangles };
    const data = makeDrumData(r.values, r.modes, r.nVertices);
    // The fine drum takes over the coarse drum's id after its signs are aligned; ringing voices keep their own data.
    if (current && r.level === 'fine' && current.level === 'coarse' && current.drum.id === id) alignSigns(data, mesh, current.drum.data, current.drum.locator);
    const drum = ctx.drums.install(id, r, polygon, data);
    const first = !current || current.drum.id !== id;
    if (current && current.drum.id !== id) ctx.drums.drop(current.drum.id);
    current = { drum, level: r.level };
    st.drum = id;
    st.level = r.level;
    if (first) {
      rung = false;
      ctx.hint('Tap the drum', 'anywhere on it; each spot sounds different');
    }
  };

  const solve = async (polygon: Float64Array, t0: number) => {
    const myGen = ++gen;
    const id = `drawn-${myGen}`;
    const run = { outcome: 'pending', coarseMs: null as number | null, fineMs: null as number | null };
    st.runs.push(run);
    outline = polygon;
    const onResult = (level: Level) => (r: Awaited<ReturnType<DrumJobs['run']>>) => {
      if (myGen !== gen) return;
      if (!r.ok) {
        if (level === 'coarse' || run.outcome === 'pending') {
          run.outcome = r.reason === 'thin' ? 'thin' : 'error';
          outline = null;
          jobs.cancel();
          if (r.reason === 'thin') reject('thin', stroke);
          else ctx.status(`could not make a drum: ${r.detail}`);
        }
        return;
      }
      if (level === 'coarse' && current?.level === 'fine' && current.drum.id === id) return; // fine arrived first
      install(r, id, polygon);
      const ms = performance.now() - t0;
      if (level === 'coarse') run.coarseMs = ms;
      else run.fineMs = ms;
      run.outcome = 'drum';
      outline = null;
    };
    const swallow = (e: unknown) => {
      if (!(e instanceof Cancelled)) run.outcome = 'error';
    };
    await Promise.all([jobs.run('coarse', polygon).then(onResult('coarse')).catch(swallow), jobs.run('fine', polygon).then(onResult('fine')).catch(swallow)]);
  };

  const presetAt = (name: string) => {
    const p = preset(name);
    const cx = rect.w / 2 / PX_PER_UNIT;
    const cy = -rect.h / 2 / PX_PER_UNIT;
    jobs.cancel();
    flatten(performance.now());
    stroke = [];
    message = null;
    void solve(Float64Array.from(p, (v, i) => v + (i % 2 ? cy : cx)), performance.now());
  };
  for (const b of document.querySelectorAll<HTMLButtonElement>('#ctl-draw [data-preset]')) b.onclick = () => presetAt(b.dataset.preset!);
  document.getElementById('clear')!.onclick = () => {
    gen++;
    jobs.cancel();
    if (current) ctx.drums.drop(current.drum.id);
    current = null;
    st.drum = '';
    st.level = '';
    outline = null;
    flatten(performance.now());
    ctx.hint('Draw a closed shape', 'with a finger, a pen or the mouse');
  };

  const path = (pts: ArrayLike<number>, close: boolean, toPx: (i: number) => [number, number]) => {
    const c = ctx.ink;
    c.beginPath();
    for (let i = 0; i < pts.length / 2; i++) {
      const [x, y] = toPx(i);
      if (i === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    if (close) c.closePath();
    c.stroke();
  };

  return {
    enter() {
      this.layout();
      ctx.hint(current ? null : 'Draw a closed shape', current ? undefined : 'with a finger, a pen or the mouse');
      ctx.status(current ? `f1 ${current.drum.f1.toFixed(1)} Hz` : '');
    },
    exit() {
      drawing = false;
    },
    layout() {
      const { w, h } = ctx.size();
      rect = { x: 0, y: 0, w, h };
      const now = performance.now();
      if (isTilted && current) {
        const r = current.drum.renderer;
        rig.set(tilted(rect, r.center[0], r.center[1], r.radius), 0, now, true);
      } else rig = new CameraRig(topDown(rect, PX_PER_UNIT));
    },
    frame(now) {
      const cam = rig.at(now);
      vp = viewProj(withParallax(cam, ctx.parallax()), rect);
      st.tilted = isTilted && !rig.moving(now);
      const { h, dpr } = ctx.size();
      if (current) ctx.drums.draw(current.drum, vp, rect, h, ctx.sound.time(now), { dpr, amplitude: ctx.reducedMotion() ? 0.5 : 1 });
      const c = ctx.ink;
      c.lineJoin = 'round';
      c.lineCap = 'round';
      if (drawing && stroke.length >= 4) {
        c.strokeStyle = rgba(COLORS.membrane, 0.95);
        c.lineWidth = 2.5;
        c.shadowColor = rgba(COLORS.membrane, 0.8);
        c.shadowBlur = 10;
        path(stroke, false, (i) => [stroke[2 * i], stroke[2 * i + 1]]);
        c.shadowBlur = 0;
      }
      if (outline) {
        const o = outline;
        c.strokeStyle = rgba(COLORS.membrane, 0.55);
        c.lineWidth = 1.5;
        c.setLineDash([6, 6]);
        path(o, true, (i) => project(vp, rect, o[2 * i], o[2 * i + 1]));
        c.setLineDash([]);
      }
      if (message && now < message.until) {
        const a = Math.min(1, (message.until - now) / 600);
        const m = message;
        c.strokeStyle = rgba(COLORS.nofit, 0.7 * a);
        c.lineWidth = 2;
        if (m.pts.length >= 4) path(m.pts, false, (i) => [m.pts[2 * i], m.pts[2 * i + 1]]);
        c.font = '500 15px ui-sans-serif, system-ui, sans-serif';
        const w = c.measureText(m.text).width;
        const x = Math.min(Math.max(12, m.x - w / 2), rect.w - w - 12);
        const y = Math.min(Math.max(28, m.y), rect.h - 16);
        c.fillStyle = `rgba(20, 8, 12, ${0.85 * a})`;
        c.fillRect(x - 10, y - 20, w + 20, 30);
        c.fillStyle = rgba(COLORS.nofit, a);
        c.fillText(m.text, x, y);
      } else message = null;
    },
    down(ev, x, y) {
      if (current && ctx.drums.strikeAt(current.drum, vp, rect, x, y, velocityOf(ev), ev.timeStamp)) {
        if (!rung) {
          rung = true;
          ctx.hint(null);
          tiltTo(performance.now());
        }
        ctx.status(`f1 ${current.drum.f1.toFixed(1)} Hz, ${current.drum.data.nVertices} vertices, ${current.level} mesh`);
        return;
      }
      // A new stroke: stop any solve in progress and look straight down again.
      gen++;
      jobs.cancel();
      if (isTilted) flatten(performance.now());
      ctx.canvas.setPointerCapture(ev.pointerId);
      drawing = true;
      stroke = [x, y];
      message = null;
      ctx.hint(null);
    },
    move(ev) {
      if (!drawing) return;
      const r = ctx.canvas.getBoundingClientRect();
      for (const e of ev.getCoalescedEvents?.() ?? [ev]) stroke.push(e.clientX - r.left, e.clientY - r.top);
    },
    up(ev) {
      if (!drawing) return;
      drawing = false;
      const shape = strokeToShape(stroke);
      if (!shape.ok) {
        st.runs.push({ outcome: shape.reason, coarseMs: null, fineMs: null });
        reject(shape.reason, stroke);
        if (!current) ctx.hint('Draw a closed shape', 'with a finger, a pen or the mouse');
        return;
      }
      void solve(shape.polygon, ev.timeStamp);
    },
  };
}
