import { DrumJobs } from '../draw/jobs';
import gwwReplayData from '../mystery/gwwReplay.json';
import type { Mat4 } from '../render/gl';
import { project, tilted, viewProj, withParallax, type Cam, type Rect } from './camera';
import { COLORS, rgba, splitRect, type Ctx, type Mode } from './context';
import { velocityOf, type Drum } from './drums';

interface GwwReplay {
  target: number[];
  runs: { from: 'A' | 'B'; start: number[]; frames: { phase: string; iter: number; rms: number; polygon: number[] }[]; final: number[]; lambdas: number[]; rms: number; shapeErrorA: number; shapeErrorB: number }[];
}

const FRAME_MS = 200;

// The isospectral drums: the two recorded searches for drum B's spectrum (one started near A, one near B) settle on
// two different outlines; then both drums can be played side by side.
export function createIsoMode(ctx: Ctx): Mode {
  const replay = gwwReplayData as GwwReplay;
  const jobs = new DrumJobs();
  const box = Object.assign(document.createElement('div'), { className: 'side-box', hidden: true });
  ctx.side.append(box);
  let rects: Rect[] = [];
  let vps: Mat4[] = [];
  let cams: Cam[] = [];
  let drums: (Drum | null)[] = [null, null];
  let t0 = 0;
  let finishing = false;

  const centre = (o: ArrayLike<number>): [number, number, number] => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < o.length; i += 2) {
      x0 = Math.min(x0, o[i]);
      x1 = Math.max(x1, o[i]);
      y0 = Math.min(y0, o[i + 1]);
      y1 = Math.max(y1, o[i + 1]);
    }
    return [(x0 + x1) / 2, (y0 + y1) / 2, 0.5 * Math.hypot(x1 - x0, y1 - y0)];
  };

  const side = () => {
    const rows = replay.target.slice(0, 10).map((t, n) => `<tr><td>${n + 1}</td><td>${t.toFixed(4)}</td><td>${replay.runs[0].lambdas[n].toFixed(4)}</td><td>${replay.runs[1].lambdas[n].toFixed(4)}</td></tr>`);
    box.innerHTML = `<div class="inv-head">Two drums, one sound</div><div class="inv-body">
      <p>In 1992 Gordon, Webb and Wolpert built two different drums with exactly the same frequencies, so the answer to Kac's question is no.</p>
      <p>Both searches here chase the spectrum of drum B (its first 20 eigenvalues). The one started near A settles on A, not B: A satisfies B's spectrum. The one started near B settles on B. Tap both: same notes, different shapes.</p>
      <div class="inv-sec">First eigenvalues</div>
      <table class="iso-table"><tr><th>n</th><th>target (B)</th><th>found from A</th><th>found from B</th></tr>${rows.join('')}</table>
      <p class="dim">Final residuals ${replay.runs.map((r) => r.rms.toExponential(1)).join(' and ')} (rms relative, on meshes where the two drums are exactly isospectral as discrete problems); the two outlines differ by ${(100 * replay.runs[0].shapeErrorB).toFixed(0)}% of their area.</p>
    </div>`;
  };

  const start = () => {
    t0 = performance.now() - (ctx.reducedMotion() ? 1e9 : 0);
    ctx.state.iso.done = false;
    finishing = false;
    for (let i = 0; i < 2; i++) {
      if (drums[i]) ctx.drums.drop(`iso-${i}`);
      drums[i] = null;
    }
    ctx.status('both searches chase the spectrum of drum B');
  };

  const finish = async () => {
    if (finishing) return;
    finishing = true;
    for (let i = 0; i < 2; i++) {
      const o = Float64Array.from(replay.runs[i].final);
      const r = await jobs.run('fine', o, 40, 1, 'ear');
      if (!r.ok) continue;
      drums[i] = ctx.drums.install(`iso-${i}`, r, o);
    }
    ctx.state.iso.done = true;
    ctx.status('same spectrum, two shapes: tap both drums');
  };

  const at = (i: number, now: number): { poly: Float64Array; frame: { phase: string; iter: number; rms: number } | null; done: boolean } => {
    const r = replay.runs[i];
    // A frame timestamp can be a little older than the replay start; clamp to the first frame.
    const f = Math.max(0, (now - t0) / FRAME_MS);
    const seq = [{ phase: 'start', iter: 0, rms: NaN, polygon: r.start }, ...r.frames];
    const k = Math.floor(f);
    if (k >= seq.length - 1) return { poly: Float64Array.from(r.final), frame: seq[seq.length - 1], done: true };
    const u = f - k;
    const a = seq[k].polygon;
    const b = seq[k + 1].polygon;
    return { poly: Float64Array.from(a, (x, j) => x + u * (b[j] - x)), frame: seq[k + 1], done: false };
  };

  document.getElementById('replay')!.onclick = start;
  let started = false;

  return {
    enter() {
      ctx.side.hidden = false;
      box.hidden = false;
      ctx.hint(null);
      side();
      this.layout();
      if (!started) {
        started = true;
        start();
      }
    },
    exit() {
      box.hidden = true;
      ctx.side.hidden = true;
    },
    layout() {
      const { w, h } = ctx.size();
      rects = splitRect({ x: 0, y: 0, w, h }, 2, w < 640);
      // One scale for both: the drums have the same area, and the camera should not hide that.
      const R = Math.max(...replay.runs.map((r) => centre(r.final)[2]));
      cams = rects.map((r, i) => {
        const [cx, cy] = centre(replay.runs[i].final);
        return tilted(r, cx, cy, R);
      });
      vps = cams.map((c, i) => viewProj(c, rects[i]));
    },
    frame(now) {
      const { h: cssH, dpr } = ctx.size();
      const t = ctx.sound.time(now);
      const c = ctx.ink;
      let all = true;
      const p = ctx.parallax();
      vps = cams.map((cam, i) => viewProj(withParallax(cam, p), rects[i]));
      for (let i = 0; i < 2; i++) {
        const s = at(i, now);
        all &&= s.done;
        const d = drums[i];
        if (d && s.done) ctx.drums.draw(d, vps[i], rects[i], cssH, t, { dpr, amplitude: ctx.reducedMotion() ? 0.5 : 1 });
        else {
          c.strokeStyle = rgba(COLORS.membrane, 0.95);
          c.lineWidth = 2;
          c.beginPath();
          for (let k = 0; k < s.poly.length; k += 2) {
            const [x, y] = project(vps[i], rects[i], s.poly[k], s.poly[k + 1]);
            if (k === 0) c.moveTo(x, y);
            else c.lineTo(x, y);
          }
          c.closePath();
          c.stroke();
        }
        const run = replay.runs[i];
        const text = s.done ? `started near ${run.from}, settled on ${run.from}` : s.frame && s.frame.iter ? `from near ${run.from}: ${s.frame.phase} mesh, iteration ${s.frame.iter}` : `from near ${run.from}`;
        c.font = '13px ui-sans-serif, system-ui, sans-serif';
        c.fillStyle = s.done ? rgba(COLORS.fit, 1) : COLORS.dim;
        c.fillText(text, rects[i].x + rects[i].w / 2 - c.measureText(text).width / 2, rects[i].y + rects[i].h - 16);
      }
      if (all) void finish();
    },
    down(ev, x, y) {
      for (let i = 0; i < 2; i++) {
        const r = rects[i];
        const d = drums[i];
        if (d && x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) ctx.drums.strikeAt(d, vps[i], r, x, y, velocityOf(ev), ev.timeStamp);
      }
    },
    move() {},
    up() {},
  };
}
