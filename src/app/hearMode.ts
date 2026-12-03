import { DrumJobs } from '../draw/jobs';
import type { DrumJobDone } from '../draw/protocol';
import { inradius, perimeter, signedArea } from '../geom/polygon';
import { shapeError } from '../inverse/shapeError';
import { SmoothShape } from '../inverse/smoothShape';
import { checkCandidates, decoyRectangle, investigateSpectrum, lineup, VERDICT_TEXT, type InvestigatorEnv, type Verdict } from '../investigator/investigate';
import { InvestigatorPanel } from '../investigator/panel';
import { REFERENCE_SEED, SCORING_SEED } from '../investigator/reference';
import { answerViewRadius, hiddenDrumParams } from '../mystery/request';
import type { Mat4 } from '../render/gl';
import { gwwPolygon } from '../spectral/meshgen/gww';
import { mulberry32 } from '../spectral/rng';
import { project, tilted, viewProj, withParallax, type Cam, type Rect } from './camera';
import { COLORS, rgba, splitRect, type Ctx, type Mode } from './context';
import { velocityOf, type Drum } from './drums';
import { DUR, tween } from './motion';
import { poolSize, SearchPool, SpectrumPool } from './pools';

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

type Hidden = { kind: 'game'; game: number } | { kind: 'polygon'; name: 'A' | 'B' };
type Done = DrumJobDone & { ok: true };

export function createHearMode(ctx: Ctx): Mode {
  const st = ctx.state.hear;
  const jobs = new DrumJobs();
  const searches = new SearchPool(poolSize(3));
  const spectra = new SpectrumPool(poolSize(3));
  const box = Object.assign(document.createElement('div'), { className: 'side-box', hidden: true });
  ctx.side.append(box);
  const panel = new InvestigatorPanel(box);
  const revealBtn = document.getElementById('reveal') as HTMLButtonElement;
  const invBtn = document.getElementById('investigate') as HTMLButtonElement;
  let seed = Number(new URLSearchParams(location.search).get('seed') ?? Date.now() % 100000);
  let pad: Rect = { x: 0, y: 0, w: 1, h: 1 };
  let ans: Rect = { x: 0, y: 0, w: 1, h: 1 };
  let vertical = false;
  let hidden: { spec: Hidden; outline: Float64Array; center: [number, number]; radiusAt: (th: number) => number; drum: Drum | null; t: Float64Array | null } | null = null;
  // Answer side: morphing outlines of the running searches, then the drum that fits.
  let morphs: (Float64Array | null)[] = [];
  let answer: { drum: Drum | null; outline: Float64Array; label: string } | null = null;
  let revealed: Float64Array | null = null;
  let revealedAt = 0;
  // Afterimages: recent outlines of each search, fading; a pulse when a search converges on a fit.
  const trails: { pts: Float64Array; at: number }[][] = [];
  const pulses: { i: number; at: number }[] = [];
  const TRAIL_MS = 900;
  let cands: { label: string; outline: Float64Array; drum: Drum | null; fits: boolean | null; hidden: boolean; shown: boolean; rect: Rect; cam: Cam; vp: Mat4 }[] | null = null;
  let answerVp: Mat4 = new Float32Array(16);
  let run = 0;
  const ripples: { x: number; y: number; t: number }[] = [];
  const results = new Map<Float64Array, Done>();

  const reset = () => {
    run++;
    searches.cancelAll();
    spectra.cancelAll();
    morphs = [];
    trails.length = 0;
    pulses.length = 0;
    answer = null;
    revealed = null;
    cands = null;
    revealBtn.disabled = true;
    ctx.drums.dropAll((id) => !id.startsWith('hear-') || id === 'hear-hidden');
  };

  const loadHidden = async (spec: Hidden) => {
    reset();
    st.hiddenReady = false;
    invBtn.disabled = true;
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
    const h = { spec, outline, center, radiusAt, drum: null as Drum | null, t: null as Float64Array | null };
    hidden = h;
    ctx.status('tuning a hidden drum...');
    const corners = spec.kind === 'polygon' ? 'ear' : 'clip';
    const r = await jobs.run('fine', outline, 40, SCORING_SEED, corners);
    if (hidden !== h || !r.ok) return;
    h.drum = ctx.drums.install('hear-hidden', r, outline);
    // The target spectrum comes from the drum's reference mesh, never used to score a shape (investigator/reference.ts).
    const ref = await jobs.run('fine', outline, 40, REFERENCE_SEED, corners);
    if (hidden !== h || !ref.ok) return;
    h.t = ref.values;
    st.hiddenReady = true;
    invBtn.disabled = spec.kind !== 'game';
    panel.reset('Spectral investigator', 'Tap the pad to hear a hidden drum. Investigate: from its spectrum alone, an estimate of its area and perimeter, then three searches from different starts, run in parallel. A shape fits when its first 20 eigenvalues match to 0.1% rms.');
    ctx.status(`a hidden drum, f1 ${h.drum.f1.toFixed(1)} Hz: tap the pad to hear it`);
  };

  const env = (gen: number): InvestigatorEnv => ({
    search: (options, inits, onProgress) => (gen !== run ? Promise.reject(new Error('cancelled')) : searches.run(options, inits, onProgress)),
    spectrum: async (o, corners) => {
      const r = await spectra.solve(o, corners, SCORING_SEED);
      results.set(o, r);
      return r.values;
    },
  });
  const finish = (gen: number, verdict: Verdict, t0: number) => {
    if (gen !== run || !st.investigation) return;
    Object.assign(st.investigation, { done: true, verdict, ms: performance.now() - t0 });
    revealBtn.disabled = false;
    ctx.status(`${VERDICT_TEXT[verdict]}. Reveal shows the hidden outline and its true area and perimeter.`);
  };
  const failed = (gen: number, e: unknown) => {
    if (gen !== run || !st.investigation) return;
    Object.assign(st.investigation, { done: true, error: e instanceof Error ? e.message : String(e) });
    if (st.investigation.error !== 'cancelled') ctx.status(`investigation stopped: ${st.investigation.error}`);
  };

  const investigate = async () => {
    if (!hidden?.t || hidden.spec.kind !== 'game') return;
    reset();
    const gen = run;
    const t0 = performance.now();
    st.investigation = { kind: 'mystery', done: false, verdict: null, fits: [], ms: 0, error: '' };
    panel.reset('Spectral investigator', 'From the spectrum alone: area and perimeter from the heat trace, then three searches from different near-circle starts, in parallel. A shape fits when its first 20 eigenvalues match to 0.1% rms.');
    ctx.status('three searches running');
    try {
      const report = await investigateSpectrum(hidden.t, env(gen), {
        seed: hidden.spec.game,
        onEvent: (e) => {
          if (gen !== run) return;
          if (e.type === 'estimates') panel.estimates(e.estimates);
          else if (e.type === 'search-start') {
            if (e.index === 0) panel.section('Searches');
            panel.searchStart(`S${e.index + 1}`, e.start, COLORS.searches[e.index]);
          } else if (e.type === 'progress') {
            panel.searchProgress(`S${e.index + 1}`, e.progress);
            const now = performance.now();
            const tr = (trails[e.index] ??= []);
            if (morphs[e.index] && (!tr.length || now - tr[tr.length - 1].at > 120)) tr.push({ pts: morphs[e.index]!, at: now });
            morphs[e.index] = e.progress.outline;
          } else if (e.type === 'search-done') {
            panel.searchDone(e.run);
            if (e.run.fits) pulses.push({ i: e.index, at: performance.now() });
            st.investigation!.fits.push(e.run.fits);
          } else if (e.type === 'conclusion') panel.conclusion(e.conclusion);
        },
      });
      if (gen !== run) return;
      const best = report.runs.find((r) => r.fits) ?? [...report.runs].sort((a, b) => a.residual20 - b.residual20)[0];
      const r = results.get(best.outline);
      morphs = [];
      answer = { drum: r ? ctx.drums.install('hear-answer', r, best.outline) : null, outline: best.outline, label: `${best.id}${best.fits ? '' : ' (closest; does not fit)'}: tap to hear` };
      finish(gen, report.verdict, t0);
    } catch (e) {
      failed(gen, e);
    }
  };

  const checkCase = async (kase: 'gww' | 'decoy') => {
    await loadHidden({ kind: 'polygon', name: kase === 'gww' ? 'B' : 'A' });
    if (!hidden?.t) return;
    const gen = run;
    const t0 = performance.now();
    const A = gwwPolygon('A');
    const outlines = kase === 'gww' ? [A, gwwPolygon('B')] : [A, decoyRectangle(A)];
    const hiddenSource = kase === 'gww' ? 1 : 0;
    const { candidates, source } = lineup(outlines, mulberry32(Number(new URLSearchParams(location.search).get('order') ?? Date.now() % 100000)));
    cands = candidates.map((c, i) => ({ label: c.label, outline: c.outline, drum: null, fits: null, hidden: source[i] === hiddenSource, shown: false, rect: ans, cam: tilted(ans, 0, 0, 1), vp: answerVp }));
    layoutCands();
    st.investigation = { kind: kase, done: false, verdict: null, fits: [], ms: 0, error: '' };
    panel.reset('Candidate check', `The hidden drum's spectrum against ${candidates.length} candidate outlines, in random order with neutral labels. A candidate fits when its first 20 eigenvalues match to 0.1% rms.`);
    try {
      const report = await checkCandidates(hidden.t, candidates, env(gen), (e) => {
        if (gen !== run || !cands) return;
        if (e.type === 'estimates') {
          panel.estimates(e.estimates);
          panel.section('Candidates');
        } else if (e.type === 'candidate') {
          panel.candidate(e.fitted);
          const i = cands.findIndex((x) => x.label === e.fitted.id);
          cands[i].fits = e.fitted.fits;
          const r = results.get(cands[i].outline);
          if (r) cands[i].drum = ctx.drums.install(`hear-cand${i}`, r, cands[i].outline);
          layoutCands();
          st.investigation!.fits.push(e.fitted.fits);
        } else if (e.type === 'conclusion') panel.conclusion(e.conclusion);
      });
      finish(gen, report.verdict, t0);
    } catch (e) {
      failed(gen, e);
    }
  };

  const reveal = () => {
    if (!hidden) return;
    panel.truth(Math.abs(signedArea(hidden.outline)), perimeter(hidden.outline));
    if (cands) {
      for (const c of cands) c.shown = true;
      const h = cands.find((c) => c.hidden)!;
      panel.mark(h.label, 'Reveal: this is the hidden drum.');
      ctx.status(`the hidden drum is ${h.label}${cands.every((c) => c.fits) ? '; the other candidate fits its spectrum just as well' : ''}`);
      return;
    }
    if (!answer) return;
    const a = shapeError(answer.outline, hidden.outline);
    revealed = a.aligned;
    revealedAt = performance.now();
    ctx.status(`the true outline (dashed), best aligned over rotation, translation and reflection: area mismatch ${(100 * a.error).toFixed(2)}%`);
  };

  document.getElementById('new')!.onclick = () => void loadHidden({ kind: 'game', game: seed++ });
  invBtn.onclick = () => void investigate();
  revealBtn.onclick = reveal;
  document.getElementById('cand-gww')!.onclick = () => void checkCase('gww');
  document.getElementById('cand-decoy')!.onclick = () => void checkCase('decoy');

  const layoutCands = () => {
    if (!cands) return;
    // Candidates side by side in the answer area (it is wide in both layouts).
    const rs = splitRect(ans, cands.length, false);
    cands.forEach((c, i) => {
      c.rect = rs[i];
      const ins = inradius(c.outline);
      const [cx, cy] = c.drum ? c.drum.renderer.center : [ins.x, ins.y];
      let R = 0;
      for (let k = 0; k < c.outline.length; k += 2) R = Math.max(R, Math.hypot(c.outline[k] - cx, c.outline[k + 1] - cy));
      c.cam = tilted(rs[i], cx, cy, R);
      c.vp = viewProj(c.cam, rs[i]);
    });
  };

  const path = (o: ArrayLike<number>, vp: Mat4, r: Rect, close = true) => {
    const c = ctx.ink;
    c.beginPath();
    for (let i = 0; i < o.length; i += 2) {
      const [x, y] = project(vp, r, o[i], o[i + 1]);
      if (i === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    if (close) c.closePath();
  };
  const label = (text: string, r: Rect, color: string = COLORS.dim) => {
    const c = ctx.ink;
    c.font = '13px ui-sans-serif, system-ui, sans-serif';
    c.fillStyle = color;
    c.fillText(text, r.x + r.w / 2 - c.measureText(text).width / 2, r.y + r.h - 16);
  };

  let started = false;
  return {
    enter() {
      ctx.side.hidden = false;
      box.hidden = false;
      ctx.hint(null);
      this.layout();
      if (!started) {
        started = true;
        void loadHidden({ kind: 'game', game: seed++ });
      } else if (hidden?.drum) ctx.status(`a hidden drum, f1 ${hidden.drum.f1.toFixed(1)} Hz: tap the pad to hear it`);
    },
    exit() {
      box.hidden = true;
      ctx.side.hidden = true;
    },
    layout() {
      const { w, h } = ctx.size();
      vertical = w < 640;
      [pad, ans] = splitRect({ x: 0, y: 0, w, h }, 2, vertical);
      layoutCands();
    },
    frame(now) {
      const { h: cssH, dpr } = ctx.size();
      const t = ctx.sound.time(now);
      const amp = ctx.reducedMotion() ? 0.5 : 1;
      const c = ctx.ink;
      // Pad: the hidden drum by sound only.
      const R = 0.38 * Math.min(pad.w, pad.h);
      const cx = pad.x + pad.w / 2;
      const cy = pad.y + pad.h / 2;
      const g = c.createRadialGradient(cx, cy, 0, cx, cy, R);
      g.addColorStop(0, 'rgba(40, 70, 110, 0.32)');
      g.addColorStop(1, 'rgba(20, 30, 50, 0.12)');
      c.fillStyle = g;
      c.beginPath();
      c.arc(cx, cy, R, 0, 2 * Math.PI);
      c.fill();
      c.strokeStyle = rgba(COLORS.membrane, 0.3);
      c.setLineDash([4, 6]);
      c.stroke();
      c.setLineDash([]);
      c.font = '300 44px ui-sans-serif, system-ui, sans-serif';
      c.fillStyle = rgba(COLORS.membrane, 0.22);
      c.fillText('?', cx - 11, cy + 15);
      while (ripples.length && now - ripples[0].t > 900) ripples.shift();
      if (!ctx.reducedMotion())
        for (const r of ripples) {
          const a = 1 - (now - r.t) / 900;
          c.strokeStyle = rgba(COLORS.membrane, 0.6 * a);
          c.lineWidth = 2;
          c.beginPath();
          c.arc(r.x, r.y, 8 + 60 * (1 - a), 0, 2 * Math.PI);
          c.stroke();
        }
      label(hidden?.drum ? 'hidden drum: tap to listen' : 'tuning...', pad);
      const par = ctx.parallax();
      if (cands) {
        for (const k of cands) {
          k.vp = viewProj(withParallax(k.cam, par), k.rect);
          if (k.drum) ctx.drums.draw(k.drum, k.vp, k.rect, cssH, t, { dpr, amplitude: amp });
          else {
            c.strokeStyle = rgba(COLORS.membrane, 0.8);
            c.lineWidth = 2;
            path(k.outline, k.vp, k.rect);
            c.stroke();
          }
          const v = k.fits === null ? 'checking...' : k.fits ? 'fits' : 'does not fit';
          label(`${k.label}: ${v}${k.shown && k.hidden ? ' (the hidden drum)' : ''}`, k.rect, k.fits === null ? COLORS.dim : rgba(k.fits ? COLORS.fit : COLORS.nofit, 1));
        }
        return;
      }
      // Answer: the three searches morphing, then the drum that fits.
      const ce = answer?.drum ? answer.drum.renderer.center : ([0, 0] as [number, number]);
      const RR = answer?.drum ? answer.drum.renderer.radius : hidden?.t ? 0.8 * answerViewRadius(hidden.t) : 1;
      answerVp = viewProj(withParallax(tilted(ans, ce[0], ce[1], RR), par), ans);
      if (answer?.drum) ctx.drums.draw(answer.drum, answerVp, ans, cssH, t, { dpr, amplitude: amp });
      const reduced = ctx.reducedMotion();
      morphs.forEach((o, i) => {
        if (!o) return;
        c.strokeStyle = COLORS.searches[i];
        const tr = trails[i] ?? [];
        while (tr.length && now - tr[0].at > TRAIL_MS) tr.shift();
        if (!reduced)
          for (const g of tr) {
            c.globalAlpha = 0.28 * (1 - (now - g.at) / TRAIL_MS);
            c.lineWidth = 1;
            path(g.pts, answerVp, ans);
            c.stroke();
          }
        const p = pulses.find((q) => q.i === i);
        const u = p ? (now - p.at) / DUR.slow : 1;
        c.globalAlpha = 0.9;
        c.lineWidth = 2;
        if (u < 1 && !reduced) {
          c.shadowColor = COLORS.searches[i];
          c.shadowBlur = 18 * (1 - u);
          c.lineWidth = 2 + 4 * (1 - u);
        }
        path(o, answerVp, ans);
        c.stroke();
        c.shadowBlur = 0;
        c.globalAlpha = 1;
      });
      if (revealed) {
        // The true outline traces itself.
        const f = reduced ? 1 : tween(revealedAt, 1200, now);
        const n = Math.max(2, Math.round((f * revealed.length) / 2));
        c.strokeStyle = rgba(COLORS.truth, 0.95);
        c.lineWidth = 2;
        c.setLineDash([7, 6]);
        path(revealed.subarray(0, 2 * n), answerVp, ans, f >= 1);
        c.stroke();
        c.setLineDash([]);
      }
      label(answer ? answer.label : morphs.length ? 'three searches, each its own colour' : 'press investigate', ans);
    },
    down(ev, x, y) {
      const inPad = x >= pad.x && x < pad.x + pad.w && y >= pad.y && y < pad.y + pad.h;
      if (inPad && hidden?.drum) {
        // Pad: the point at (rho, theta) of the pad circle is struck at rho r(theta) from the drum's centre.
        const R = 0.38 * Math.min(pad.w, pad.h);
        const dx = x - pad.x - pad.w / 2;
        const dy = -(y - pad.y - pad.h / 2);
        const rho = Math.hypot(dx, dy) / R;
        if (rho > 1) return;
        const th = Math.atan2(dy, dx);
        const rr = 0.97 * rho * hidden.radiusAt(th);
        if (ctx.drums.strikeWorld(hidden.drum, hidden.center[0] + rr * Math.cos(th), hidden.center[1] + rr * Math.sin(th), velocityOf(ev), ev.timeStamp)) ripples.push({ x, y, t: performance.now() });
        return;
      }
      if (cands) {
        for (const k of cands) if (k.drum && x >= k.rect.x && x < k.rect.x + k.rect.w && y >= k.rect.y && y < k.rect.y + k.rect.h) ctx.drums.strikeAt(k.drum, k.vp, k.rect, x, y, velocityOf(ev), ev.timeStamp);
        return;
      }
      if (answer?.drum) ctx.drums.strikeAt(answer.drum, answerVp, ans, x, y, velocityOf(ev), ev.timeStamp);
    },
    move() {},
    up() {},
  };
}
