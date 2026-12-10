import { alignSigns } from '../draw/align';
import type { Level } from '../draw/drum';
import { Cancelled, DrumJobs } from '../draw/jobs';
import type { DrumJobDone } from '../draw/protocol';
import { finishOutline, PX_PER_UNIT, strokeToShape, type RejectReason } from '../draw/stroke';
import type { Mat4 } from '../render/gl';
import { CameraRig, project, projectAll, tilted, topDown, viewProj, withParallax, type Rect } from './camera';
import { COLORS, rgba, type Ctx, type DrawApi, type Mode } from './context';
import { drumDataOf, velocityOf, type Drum, type DrawLook } from './drums';
import { DUR, easeOut, reveal as revealEl, shake, tween } from './motion';
import { alignLoop, resampleCount } from './outline';
import { encodeOutline } from './share';
import { timed } from './timing';

// Rejection reasons in plain words.
const PLAIN: Record<RejectReason, string> = {
  tiny: 'That was a tap or a tiny scribble. Draw a bigger loop.',
  open: "The loop isn't closed. End near where you started.",
  'self-intersecting': 'The line crosses itself. Draw one simple loop.',
  'too-small': 'Too small to ring well. Draw it bigger.',
  'too-large': 'Too big to fit the sound range. Draw it smaller.',
  thin: 'Part of it is too thin. Avoid narrow necks and spikes.',
};

// Presets in world units around (0, 0), counter-clockwise; placed at the canvas centre.
function preset(name: string, scale = 1): Float64Array {
  const ring = (n: number, r: (th: number) => number) => Float64Array.from({ length: 2 * n }, (_, k) => {
    const th = (2 * Math.PI * (k >> 1)) / n;
    return (k & 1 ? Math.sin(th) : Math.cos(th)) * r(th) * scale;
  });
  if (name === 'disk') return ring(96, () => 0.85);
  if (name === 'square') return Float64Array.from([-0.75, -0.75, 0.75, -0.75, 0.75, 0.75, -0.75, 0.75]).map((v) => v * scale);
  if (name === 'star') return ring(10, (th) => (Math.round(th / (Math.PI / 5)) % 2 ? 0.6 : 1.05));
  // The intro drum: a gently asymmetric pebble, so its modes are not those of a disk.
  if (name === 'pebble') return ring(128, (th) => Math.exp(0.11 * Math.cos(2 * th - 0.5) + 0.07 * Math.sin(3 * th) - 0.03 * Math.cos(4 * th)));
  // Guitar body: two bouts of different size and a waist, along y.
  return ring(160, (th) => 0.72 * Math.exp(0.22 * Math.cos(2 * (th - Math.PI / 2)) + 0.12 * Math.cos(th + Math.PI / 2) - 0.1 * Math.cos(4 * (th - Math.PI / 2))));
}

const DRAG_PX = 10; // a press on a drum that moves this far becomes a stroke
const SNAP_N = 96;

export function createDrawMode(ctx: Ctx): Mode {
  const jobs = new DrumJobs();
  const st = ctx.state.draw;
  const toast = document.getElementById('toast')!;
  let gen = 0;
  let current: { drum: Drum; level: Level; intro: boolean } | null = null;
  let rect: Rect = { x: 0, y: 0, w: 1, h: 1 };
  let rig = new CameraRig(topDown({ x: 0, y: 0, w: 1, h: 1 }, PX_PER_UNIT));
  let vp: Mat4 = new Float32Array(16);
  let isTilted = false;
  let rung = false;
  let stroke: number[] = [];
  let predicted: number[] = [];
  let drawing = false;
  let press: { x: number; y: number } | null = null;
  // Choreography, on performance.now() times.
  let introAt: number | null = null; // the intro began (first frame of the mode)
  let introPoly: Float64Array | null = null; // the intro drum's outline (world), drawn as ink until its mesh is ready
  let flood: { x: number; y: number; at: number | null; R: number } | null = null; // origin (world), start time
  let snap: { from: Float64Array; to: Float64Array; at: number } | null = null; // stroke -> smoothed outline (px)
  let rejected: { pts: number[]; at: number } | null = null;
  let toastTimer = 0;
  const levels = new Float32Array(64);
  const comb = { peak: 0 };
  const strikes = { intro: 0, drawn: 0 };
  const shareBtn = document.getElementById('share') as HTMLButtonElement;
  const quietHints = () => ctx.state.hero || ctx.storyActive();

  const toPx = (X: number, Y: number): [number, number] => [X * PX_PER_UNIT, -Y * PX_PER_UNIT];
  const toWorld = (x: number, y: number): [number, number] => [x / PX_PER_UNIT, -y / PX_PER_UNIT];

  const tiltTo = (now: number, tilt?: number) => {
    if (!current) return;
    const r = current.drum.renderer;
    isTilted = true;
    rig.set(tilted(rect, r.center[0], r.center[1], r.radius, tilt), 1100, now, ctx.reducedMotion());
  };
  const flatten = (now: number) => {
    isTilted = false;
    rig.set(topDown(rect, PX_PER_UNIT), 350, now, ctx.reducedMotion());
  };

  // Rejection reasons appear where the hint lives, under the stage, so they never cover a shape.
  const say = (text: string | null) => {
    clearTimeout(toastTimer);
    if (text === null) {
      if (!toast.hidden) revealEl(toast, false);
      return;
    }
    toast.textContent = text;
    ctx.hint(null);
    revealEl(toast, true);
    shake(toast);
    toastTimer = window.setTimeout(() => {
      say(null);
      if (!current && !drawing) ctx.hint('Draw a closed shape', 'with a finger, a pen or the mouse');
    }, 3500);
  };

  const reject = (reason: RejectReason, pts: number[]) => {
    rejected = { pts, at: performance.now() };
    say(PLAIN[reason]);
    ctx.status(`rejected: ${reason}`);
  };

  const install = (r: DrumJobDone, id: string, polygon: Float64Array, intro: boolean) => {
    const mesh = { vertices: r.vertices, triangles: r.triangles };
    const data = timed(ctx.state, 'drum data', () => drumDataOf(r));
    // The fine drum takes over the coarse drum's id after its signs are aligned; ringing voices keep their own data.
    if (current && r.level === 'fine' && current.level === 'coarse' && current.drum.id === id) timed(ctx.state, 'align signs', () => alignSigns(data, mesh, current!.drum.data, current!.drum.locator));
    const drum = ctx.drums.install(id, r, polygon, data);
    const first = !current || current.drum.id !== id;
    if (current && current.drum.id !== id) ctx.drums.drop(current.drum.id);
    current = { drum, level: r.level, intro };
    shareBtn.hidden = intro;
    if (flood) drum.renderer.setRimOrigin(flood.x, flood.y);
    if (!intro) {
      st.drum = id;
      st.level = r.level;
    }
    if (first) {
      rung = false;
      const now = performance.now();
      if (intro) {
        introAt ??= now;
      } else {
        if (flood) flood.at = now;
        if (!quietHints()) ctx.hint('Tap the drum', 'anywhere on it; each spot sounds different');
      }
    }
  };

  const solve = async (polygon: Float64Array, t0: number, intro = false) => {
    const myGen = ++gen;
    const id = intro ? 'intro' : `drawn-${myGen}`;
    const run = { outcome: 'pending', coarseMs: null as number | null, fineMs: null as number | null };
    if (!intro) st.runs.push(run);
    const onResult = (level: Level) => (r: Awaited<ReturnType<DrumJobs['run']>>) => {
      if (myGen !== gen) return;
      if (!r.ok) {
        if (level === 'coarse' || run.outcome === 'pending') {
          run.outcome = r.reason === 'thin' ? 'thin' : 'error';
          snap = null;
          jobs.cancel();
          if (r.reason === 'thin') reject('thin', stroke);
          else ctx.status(`could not make a drum: ${r.detail}`);
        }
        return;
      }
      if (level === 'coarse' && current?.level === 'fine' && current.drum.id === id) return; // fine arrived first
      install(r, id, polygon, intro);
      const ms = performance.now() - t0;
      if (level === 'coarse') run.coarseMs = ms;
      else run.fineMs = ms;
      run.outcome = 'drum';
    };
    const swallow = (e: unknown) => {
      if (!(e instanceof Cancelled)) run.outcome = 'error';
    };
    await Promise.all([jobs.run('coarse', polygon).then(onResult('coarse')).catch(swallow), jobs.run('fine', polygon).then(onResult('fine')).catch(swallow)]);
  };

  // Flood origin and reach (world units) for a new drum's outline.
  const floodFrom = (X: number, Y: number, polygon: Float64Array) => {
    let R = 0;
    for (let i = 0; i < polygon.length; i += 2) R = Math.max(R, Math.hypot(polygon[i] - X, polygon[i + 1] - Y));
    flood = { x: X, y: Y, at: null, R };
  };

  const presetAt = (name: string, intro = false) => {
    const scale = intro ? Math.min(1.15, Math.max(0.5, (0.27 * Math.min(rect.w, rect.h)) / PX_PER_UNIT)) : 1;
    const p = preset(name, scale);
    const cx = (rect.x + rect.w / 2) / PX_PER_UNIT;
    const cy = -(rect.y + rect.h / 2) / PX_PER_UNIT;
    jobs.cancel();
    if (!intro) flatten(performance.now());
    stroke = [];
    snap = null;
    const polygon = Float64Array.from(p, (v, i) => v + (i % 2 ? cy : cx));
    if (intro) {
      flood = null;
      introPoly = polygon;
      // The intro is seen tilted from the first frame, around the outline (the drum's renderer uses the same centre).
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let i = 0; i < polygon.length; i += 2) {
        x0 = Math.min(x0, polygon[i]);
        x1 = Math.max(x1, polygon[i]);
        y0 = Math.min(y0, polygon[i + 1]);
        y1 = Math.max(y1, polygon[i + 1]);
      }
      isTilted = true;
      rig.set(tilted(rect, (x0 + x1) / 2, (y0 + y1) / 2, 0.5 * Math.hypot(x1 - x0, y1 - y0), 0.62), 0, performance.now(), true);
    } else floodFrom(cx, cy, polygon);
    void solve(polygon, performance.now(), intro);
  };
  for (const b of document.querySelectorAll<HTMLButtonElement>('#ctl-draw [data-preset]')) b.onclick = () => presetAt(b.dataset.preset!);
  const clearStage = () => {
    gen++;
    jobs.cancel();
    if (current) ctx.drums.drop(current.drum.id);
    current = null;
    shareBtn.hidden = true;
    st.drum = '';
    st.level = '';
    snap = null;
    flood = null;
    flatten(performance.now());
    ctx.status('');
    introPoly = null;
  };
  document.getElementById('clear')!.onclick = () => {
    clearStage();
    ctx.hint('Draw a closed shape', 'with a finger, a pen or the mouse');
  };

  const path = (pts: ArrayLike<number>, close: boolean, dx = 0, dy = 0) => {
    const c = ctx.ink;
    c.beginPath();
    for (let i = 0; i < pts.length / 2; i++) {
      if (i === 0) c.moveTo(pts[0] + dx, pts[1] + dy);
      else c.lineTo(pts[2 * i] + dx, pts[2 * i + 1] + dy);
    }
    if (close) c.closePath();
    c.stroke();
  };
  // Glowing ink: a wide soft pass under a bright core.
  const ink = (pts: ArrayLike<number>, close: boolean, alpha: number, dx = 0, dy = 0, color: readonly [number, number, number] = COLORS.membrane) => {
    const c = ctx.ink;
    c.lineJoin = 'round';
    c.lineCap = 'round';
    c.strokeStyle = rgba(color, 0.22 * alpha);
    c.lineWidth = 7;
    path(pts, close, dx, dy);
    c.strokeStyle = rgba(color, 0.95 * alpha);
    c.lineWidth = 2.2;
    c.shadowColor = rgba(color, 0.9 * alpha);
    c.shadowBlur = 12;
    path(pts, close, dx, dy);
    c.shadowBlur = 0;
  };

  // Share: the drawn outline in the link's fragment (nothing is sent anywhere).
  shareBtn.onclick = async () => {
    if (!current || current.intro) return;
    const url = `${location.origin}${location.pathname}#d=${encodeOutline(current.drum.outline)}`;
    try {
      await navigator.clipboard.writeText(url);
      ctx.cue('Link copied. Whoever opens it gets this drum, and can try to hear its shape.');
    } catch {
      history.replaceState(null, '', url);
      ctx.cue('The link to this drum is now in the address bar: copy it from there.');
    }
  };

  const api: DrawApi = {
    clear: () => clearStage(),
    intro() {
      if (current?.intro || (introPoly && !current)) return;
      gen++;
      jobs.cancel();
      if (current) ctx.drums.drop(current.drum.id);
      current = null;
      st.drum = '';
      st.level = '';
      shareBtn.hidden = true;
      introAt = null;
      rung = false;
      presetAt('pebble', true);
    },
    drawn: () => (current && !current.intro ? current.drum.outline : null),
    strikes: () => ({ ...strikes }),
    load(outline) {
      const shape = finishOutline(outline);
      if (!shape.ok) return PLAIN[shape.reason];
      const cx = (rect.x + rect.w / 2) / PX_PER_UNIT, cy = -(rect.y + rect.h / 2) / PX_PER_UNIT;
      let mx = 0, my = 0;
      const n = shape.polygon.length / 2;
      for (let i = 0; i < shape.polygon.length; i += 2) {
        mx += shape.polygon[i] / n;
        my += shape.polygon[i + 1] / n;
      }
      const poly = Float64Array.from(shape.polygon, (v, i) => v + (i % 2 ? cy - my : cx - mx));
      jobs.cancel();
      introPoly = null;
      flatten(performance.now());
      stroke = [];
      snap = null;
      floodFrom(cx, cy, poly);
      void solve(poly, performance.now());
      return null;
    },
  };

  let introStarted = false;
  const startStroke = (ev: PointerEvent, x: number, y: number) => {
    gen++;
    jobs.cancel();
    if (isTilted) flatten(performance.now());
    ctx.canvas.setPointerCapture(ev.pointerId);
    drawing = true;
    stroke = [x, y];
    predicted = [];
    snap = null;
    rejected = null;
    introPoly = null;
    say(null);
    ctx.hint(null);
  };

  return {
    enter() {
      this.layout();
      if (!introStarted) {
        introStarted = true;
        if (!quietHints()) ctx.hint('Tap the drum.', 'Or draw your own.');
        presetAt('pebble', true);
      } else if (quietHints()) ctx.hint(null);
      else ctx.hint(current ? null : 'Draw a closed shape', current ? undefined : 'with a finger, a pen or the mouse');
    },
    exit() {
      drawing = false;
      press = null;
      clearTimeout(toastTimer);
      toast.hidden = true;
    },
    layout() {
      rect = ctx.stageRect();
      const now = performance.now();
      if (isTilted && current) {
        const r = current.drum.renderer;
        rig.set(tilted(rect, r.center[0], r.center[1], r.radius, rig.target.tilt), 0, now, true);
      } else if (!isTilted) rig = new CameraRig(topDown(rect, PX_PER_UNIT));
    },
    frame(now) {
      const cam = rig.at(now);
      vp = viewProj(withParallax(cam, ctx.parallax()), rect);
      st.tilted = isTilted && !rig.moving(now);
      const { h, dpr } = ctx.size();
      const reduced = ctx.reducedMotion();
      if (introPoly && introAt === null) introAt = now;
      const introDrawn = !!current?.intro;
      if (introPoly && !introDrawn && current === null && !reduced) {
        // The rim draws itself in light from the first frame; the drum's own rim takes over at the same point.
        const f = tween(introAt!, 1200, now);
        const p = introPoly;
        let start = 0;
        for (let i = 2; i < p.length; i += 2) if (p[i + 1] < p[start + 1]) start = i;
        const n = p.length >> 1;
        const k = Math.max(2, Math.round(f * n));
        const pts: number[] = [];
        for (let j = 0; j <= k && j <= n; j++) pts.push(...project(vp, rect, p[(start + 2 * j) % p.length], p[(start + 2 * j + 1) % p.length]));
        if (f > 0) ink(pts, false, 1);
      }
      if (current) {
        const look: DrawLook = { dpr, amplitude: reduced ? 0.5 : 1 };
        if (current.intro && !reduced && introAt !== null) {
          look.reveal = tween(introAt, 1200, now);
          look.fade = tween(introAt + 400, 900, now);
          look.idle = rung ? 0 : 0.35 * tween(introAt + 1100, 1600, now);
        }
        if (flood && flood.at !== null && !reduced) {
          const u = tween(flood.at, DUR.slow + 120, now, easeOut);
          if (u < 1) look.flood = [flood.x, flood.y, 1.05 * flood.R * u, 0.12 * flood.R];
        }
        const t = ctx.sound.time(now);
        ctx.drums.draw(current.drum, vp, rect, h, t, look);
        ctx.sound.envelopes(current.drum.id, t, levels);
        ctx.strip.draw(ctx.canvas, h, dpr, ctx.drums.hdr, [{ lambdas: current.drum.data.lambdas, levels, state: comb }]);
      }
      if (drawing && stroke.length >= 4) ink(predicted.length ? [...stroke, ...predicted] : stroke, false, 1);
      if (snap) {
        // The stroke snaps to its smoothed outline, then fades as the membrane floods in.
        const s = snap;
        const u = tween(s.at, reduced ? 0 : DUR.base, now, easeOut);
        const pts = u >= 1 ? s.to : s.from.map((v, i) => v + u * (s.to[i] - v));
        const fade = flood && flood.at !== null ? 1 - tween(flood.at, reduced ? 0 : DUR.slow, now) : 1;
        if (fade > 0) ink(pts, true, fade);
        else snap = null;
      }
      if (rejected) {
        // Shake gently, then dissolve.
        const t = (now - rejected.at) / 1000;
        const dx = reduced ? 0 : 7 * Math.exp(-t / 0.12) * Math.sin(2 * Math.PI * 11 * t);
        const a = 1 - tween(rejected.at + 250, 650, now);
        if (a > 0) ink(rejected.pts, false, a, dx, 0, COLORS.nofit);
        else rejected = null;
      }
    },
    down(ev, x, y) {
      if (current && ctx.drums.strikeAt(current.drum, vp, rect, x, y, velocityOf(ev), ev.timeStamp)) {
        press = { x, y };
        strikes[current.intro ? 'intro' : 'drawn']++;
        ctx.explain('still', 'The glowing lines stay still while the rest of the drum moves.');
        if (!ctx.strip.el.classList.contains('off')) ctx.explain('notes', 'Each line in the strip below is one note your drum plays.');
        if (!rung) {
          rung = true;
          ctx.hint(null);
          if (!current.intro) tiltTo(performance.now());
        }
        const q = ctx.state.render;
        ctx.status(`f₁ = ${current.drum.f1.toFixed(1)} Hz · λ₁ = ${current.drum.data.lambdas[0].toFixed(3)} · ${current.drum.data.nVertices} vertices (${current.level} mesh) · render tier ${q.tier}: ${q.pipeline.toUpperCase()}, DPR ${q.dpr}, bloom ${q.bloomMips}`);
        return;
      }
      // Off the drum: a stroke begins once the press moves (a stray tap changes nothing).
      press = { x, y };
    },
    move(ev, x, y) {
      if (press && !drawing) {
        // A press that moved: draw from where it started (on a drum, the press has already struck it).
        if (Math.hypot(x - press.x, y - press.y) < DRAG_PX) return;
        const p = press;
        press = null;
        startStroke(ev, p.x, p.y);
      }
      if (!drawing) return;
      const r = ctx.canvas.getBoundingClientRect();
      for (const e of ev.getCoalescedEvents?.() ?? [ev]) stroke.push(e.clientX - r.left, e.clientY - r.top);
      predicted = [];
      for (const e of ev.getPredictedEvents?.() ?? []) predicted.push(e.clientX - r.left, e.clientY - r.top);
    },
    shapes() {
      const out: number[][] = [];
      if (current) out.push(projectAll(vp, rect, current.drum.outline));
      else if (introPoly) out.push(projectAll(vp, rect, introPoly));
      return out;
    },
    api,
    up(ev) {
      press = null;
      if (!drawing) return;
      drawing = false;
      predicted = [];
      const shape = timed(ctx.state, 'stroke to shape', () => strokeToShape(stroke));
      if (!shape.ok) {
        st.runs.push({ outcome: shape.reason, coarseMs: null, fineMs: null });
        reject(shape.reason, stroke);
        return;
      }
      const poly = shape.polygon;
      const px = new Float64Array(poly.length);
      for (let i = 0; i < poly.length; i += 2) [px[i], px[i + 1]] = toPx(poly[i], poly[i + 1]);
      const from = resampleCount(stroke, SNAP_N, true);
      snap = { from, to: alignLoop(from, resampleCount(px, SNAP_N, true)), at: performance.now() };
      floodFrom(...toWorld(stroke[0], stroke[1]), poly);
      void solve(poly, ev.timeStamp);
    },
  };
}
