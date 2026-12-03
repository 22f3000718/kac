import { DrumJobs } from '../draw/jobs';
import type { DrumJobDone } from '../draw/protocol';
import { perimeter, signedArea } from '../geom/polygon';
import { shapeError } from '../inverse/shapeError';
import { SmoothShape } from '../inverse/smoothShape';
import { investigateSpectrum, VERDICT_TEXT, type InvestigatorEnv, type Verdict } from '../investigator/investigate';
import { InvestigatorPanel } from '../investigator/panel';
import { REFERENCE_SEED, SCORING_SEED } from '../investigator/reference';
import { answerViewRadius, hiddenDrumParams } from '../mystery/request';
import type { Mat4 } from '../render/gl';
import { fitView, project, projectAll, viewProj, withParallax, type Cam, type Rect } from './camera';
import { COLORS, rgba, SEARCH_STYLES, type Ctx, type Mode } from './context';
import { velocityOf, type Drum } from './drums';
import { DUR, tween } from './motion';
import { poolSize, SearchPool, SpectrumPool } from './pools';
import { Strip, type Comb } from './strip';

type Done = DrumJobDone & { ok: true };
type Step = 1 | 2 | 3 | 4; // listen, investigate, reveal, revealed

const LABEL_BAND = 36; // px reserved under the shapes for their label

// Hear the shape: a hidden drum you can only hear (the sound tile), three searches that reconstruct it from its
// spectrum (the hero canvas), and the verdict; then Reveal. The flow shows one step's action at a time.
export function createHearMode(ctx: Ctx): Mode {
  const st = ctx.state.hear;
  const jobs = new DrumJobs();
  const searches = new SearchPool(poolSize(3));
  const spectra = new SpectrumPool(poolSize(3));
  const box = Object.assign(document.createElement('div'), { className: 'side-box', hidden: true });
  const steps = document.createElement('ol');
  steps.className = 'steps';
  steps.innerHTML = '<li>1 · Listen</li><li>2 · Investigate</li><li>3 · Reveal</li>';
  box.append(steps);
  ctx.side.append(box);
  const panel = new InvestigatorPanel(box);
  const tile = document.createElement('button');
  tile.className = 'tile';
  tile.hidden = true;
  tile.setAttribute('aria-label', 'Hidden drum: tap to listen');
  tile.innerHTML = '<b>Hidden drum</b><span>Tap to listen</span><div class="strip-plot"></div>';
  document.getElementById('stage')!.append(tile);
  const tileComb = new Strip(ctx.gl, tile);
  const btn = {
    listen: document.getElementById('listen') as HTMLButtonElement,
    investigate: document.getElementById('investigate') as HTMLButtonElement,
    reveal: document.getElementById('reveal') as HTMLButtonElement,
    next: document.getElementById('new') as HTMLButtonElement,
  };
  let seed = Number(new URLSearchParams(location.search).get('seed') ?? Date.now() % 100000);
  let hero: Rect = { x: 0, y: 0, w: 1, h: 1 };
  let hidden: { game: number; outline: Float64Array; radiusAt: (th: number) => number; drum: Drum | null; t: Float64Array | null } | null = null;
  let morphs: (Float64Array | null)[] = [];
  let lambdas: (Float64Array | null)[] = [];
  let rms: number[] = [];
  let answer: { drum: Drum | null; outline: Float64Array; label: string } | null = null;
  let revealed: Float64Array | null = null;
  let revealedAt = 0;
  let cam: Cam = { tx: 0, ty: 0, dist: 1, tilt: 0.85 };
  let vp: Mat4 = new Float32Array(16);
  let run = 0;
  let step: Step = 1;
  const trails: { pts: Float64Array; at: number }[][] = [];
  const pulses: { i: number; at: number }[] = [];
  const TRAIL_MS = 900;
  const results = new Map<Float64Array, Done>();
  const levels = { hidden: new Float32Array(64), answer: new Float32Array(64) };
  const combState = { hidden: { peak: 0 }, answer: { peak: 0 }, tile: { peak: 0 } };

  const setStep = (s: Step) => {
    step = s;
    [...steps.children].forEach((li, i) => (li.className = i + 1 < s ? 'done' : i + 1 === s ? 'on' : ''));
    btn.listen.hidden = s !== 1;
    btn.investigate.hidden = s !== 2;
    btn.reveal.hidden = s !== 3;
    btn.next.className = s === 4 ? 'btn primary' : 'btn';
    ctx.sheet(['', 'Step 1 of 3 · Listen to the hidden drum', 'Step 2 of 3 · Investigate its shape', 'Step 3 of 3 · Reveal the true outline', 'Revealed · the true outline is dashed'][s]);
  };

  const reset = () => {
    run++;
    searches.cancelAll();
    spectra.cancelAll();
    morphs = [];
    lambdas = [];
    rms = [];
    trails.length = 0;
    pulses.length = 0;
    answer = null;
    revealed = null;
    ctx.drums.dropAll((id) => !id.startsWith('hear-') || id === 'hear-hidden');
  };

  // The camera frames a circle of the size the spectrum implies (its area), so the morph starts and ends in view.
  const frameFor = (R: number) => {
    const pts: number[] = [];
    for (let i = 0; i < 48; i++) pts.push(R * Math.cos((2 * Math.PI * i) / 48), R * Math.sin((2 * Math.PI * i) / 48));
    cam = fitView({ ...hero, h: hero.h - LABEL_BAND }, pts, 0.85, 20, 0.15 * R);
  };

  const loadHidden = async (game: number) => {
    reset();
    st.hiddenReady = false;
    setStep(1);
    btn.listen.disabled = true;
    const shape = SmoothShape.create(3, hiddenDrumParams(game));
    const outline = shape.outline(256);
    const h = { game, outline, radiusAt: (th: number) => shape.radius(th), drum: null as Drum | null, t: null as Float64Array | null };
    hidden = h;
    panel.reset('A hidden drum', 'Its outline is hidden. Investigate estimates its area and perimeter from its spectrum alone (heat trace), then runs three searches from different near-circle starts, in parallel. A shape fits when its first 20 eigenvalues match to 0.1% rms.', 'This drum is hidden: you can only hear it. Listen, then let the investigator work out its shape from the sound alone.');
    ctx.status('tuning a hidden drum…');
    const r = await jobs.run('fine', outline, 40, SCORING_SEED, 'clip');
    if (hidden !== h || !r.ok) return;
    h.drum = ctx.drums.install('hear-hidden', r, outline);
    // The target spectrum comes from the drum's reference mesh, never used to score a shape (investigator/reference.ts).
    const ref = await jobs.run('fine', outline, 40, REFERENCE_SEED, 'clip');
    if (hidden !== h || !ref.ok) return;
    h.t = ref.values;
    frameFor(0.8 * answerViewRadius(h.t));
    st.hiddenReady = true;
    btn.listen.disabled = false;
    ctx.status(`hidden drum: f₁ = ${h.drum.f1.toFixed(1)} Hz, λ₁ = ${h.t[0].toFixed(3)} (reference mesh)`);
  };

  const listen = async () => {
    if (!hidden?.drum) return;
    if (step === 1) setStep(2);
    await ctx.drums.strikeThree(hidden.drum);
  };

  const env = (gen: number): InvestigatorEnv => ({
    search: (options, inits, onProgress) => (gen !== run ? Promise.reject(new Error('cancelled')) : searches.run(options, inits, onProgress)),
    spectrum: async (o, corners) => {
      const r = await spectra.solve(o, corners, SCORING_SEED);
      results.set(o, r);
      return r.values;
    },
  });

  const investigate = async () => {
    if (!hidden?.t) return;
    reset();
    setStep(2);
    btn.investigate.disabled = true;
    btn.investigate.textContent = 'Investigating…';
    const gen = run;
    const t0 = performance.now();
    st.investigation = { kind: 'mystery', done: false, verdict: null, fits: [], ms: 0, error: '' };
    panel.reset('Investigating', 'From the spectrum alone: area and perimeter from the heat trace, then three searches from different near-circle starts, in parallel. A shape fits when its first 20 eigenvalues match to 0.1% rms.', 'Three searches reshape a drum until it sounds like the hidden one.');
    ctx.status('three searches running');
    ctx.sheet('Step 2 of 3 · Three searches running…');
    const done = () => {
      btn.investigate.disabled = false;
      btn.investigate.textContent = 'Investigate';
    };
    try {
      const report = await investigateSpectrum(hidden.t, env(gen), {
        seed: hidden.game,
        onEvent: (e) => {
          if (gen !== run) return;
          if (e.type === 'estimates') panel.estimates(e.estimates);
          else if (e.type === 'search-start') {
            if (e.index === 0) panel.section('Searches');
            panel.searchStart(`S${e.index + 1}`, e.start, SEARCH_STYLES[e.index].swatch);
          } else if (e.type === 'progress') {
            panel.searchProgress(`S${e.index + 1}`, e.progress);
            const now = performance.now();
            const tr = (trails[e.index] ??= []);
            if (morphs[e.index] && (!tr.length || now - tr[tr.length - 1].at > 120)) tr.push({ pts: morphs[e.index]!, at: now });
            morphs[e.index] = e.progress.outline;
            lambdas[e.index] = e.progress.lambdas;
            rms[e.index] = e.progress.rms;
          } else if (e.type === 'search-done') {
            panel.searchDone(e.run);
            if (e.run.fits) pulses.push({ i: e.index, at: performance.now() });
            st.investigation!.fits.push(e.run.fits);
          } else if (e.type === 'conclusion') panel.conclusion(e.conclusion);
        },
      });
      done();
      if (gen !== run) return;
      const best = report.runs.find((r) => r.fits) ?? [...report.runs].sort((a, b) => a.residual20 - b.residual20)[0];
      const r = results.get(best.outline);
      morphs = [];
      answer = { drum: r ? ctx.drums.install('hear-answer', r, best.outline) : null, outline: best.outline, label: `${best.id.replace('S', 'Search ')}${best.fits ? '' : ' (closest; no match)'} · tap to hear` };
      if (answer.drum) cam = fitView({ ...hero, h: hero.h - LABEL_BAND }, best.outline, 0.85, 20, 0.22 * answer.drum.renderer.radius);
      Object.assign(st.investigation, { done: true, verdict: report.verdict as Verdict, ms: performance.now() - t0 });
      setStep(3);
      ctx.sheet(`${VERDICT_TEXT[report.verdict]} · Step 3: Reveal`);
      ctx.status(`${VERDICT_TEXT[report.verdict]} · ${(st.investigation.ms / 1000).toFixed(1)} s`);
    } catch (e) {
      done();
      if (gen !== run || !st.investigation) return;
      Object.assign(st.investigation, { done: true, error: e instanceof Error ? e.message : String(e) });
      if (st.investigation.error !== 'cancelled') ctx.status(`investigation stopped: ${st.investigation.error}`);
    }
  };

  const reveal = () => {
    if (!hidden || !answer) return;
    panel.truth(Math.abs(signedArea(hidden.outline)), perimeter(hidden.outline));
    const a = shapeError(answer.outline, hidden.outline);
    revealed = a.aligned;
    revealedAt = performance.now();
    setStep(4);
    ctx.status(`true outline (dashed), best aligned over rotation, translation and reflection: area mismatch ${(100 * a.error).toFixed(2)}%`);
  };

  btn.listen.onclick = () => void listen();
  btn.investigate.onclick = () => void investigate();
  btn.reveal.onclick = reveal;
  btn.next.onclick = () => void loadHidden(seed++);

  // The tile: a point of the tile, mapped to the unit disk at (rho, theta), is struck at rho r(theta) from the centre.
  tile.addEventListener('pointerdown', (ev) => {
    void ctx.sound.start();
    if (!hidden?.drum) return;
    const r = tile.getBoundingClientRect();
    const dx = ((ev.clientX - r.left) / r.width) * 2 - 1;
    const dy = -(((ev.clientY - r.top) / r.height) * 2 - 1);
    const rho = Math.min(0.95, Math.hypot(dx, dy));
    const th = Math.atan2(dy, dx);
    const rr = rho * hidden.radiusAt(th);
    ctx.drums.strikeWorld(hidden.drum, rr * Math.cos(th), rr * Math.sin(th), velocityOf(ev), ev.timeStamp);
    if (step === 1) setStep(2);
  });

  const path = (o: ArrayLike<number>, close: boolean, toPx: (x: number, y: number) => [number, number]) => {
    const c = ctx.ink;
    c.beginPath();
    for (let i = 0; i < o.length; i += 2) {
      const [x, y] = toPx(o[i], o[i + 1]);
      if (i === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    if (close) c.closePath();
  };
  const inHero = (x: number, y: number) => project(vp, hero, x, y);

  let started = false;
  return {
    enter() {
      ctx.side.hidden = false;
      box.hidden = false;
      tile.hidden = false;
      ctx.hint(null);
      ctx.strip.setMirror(true, ['hidden drum', 'search']);
      this.layout();
      if (!started) {
        started = true;
        void loadHidden(seed++);
      }
    },
    exit() {
      box.hidden = true;
      tile.hidden = true;
      ctx.side.hidden = true;
      ctx.strip.setMirror(false);
    },
    layout() {
      const s = ctx.stageRect();
      const tr = { x: tile.offsetLeft, y: tile.offsetTop, w: tile.offsetWidth, h: tile.offsetHeight };
      // The hero takes the stage beside the tile (wide screens) or under it (narrow ones).
      hero = s.w >= 640 ? { x: tr.x + tr.w + 8, y: 0, w: s.w - tr.x - tr.w - 8, h: s.h } : { x: 0, y: tr.y + tr.h + 4, w: s.w, h: s.h - tr.y - tr.h - 4 };
      if (answer?.drum) cam = fitView({ ...hero, h: hero.h - LABEL_BAND }, answer.outline, 0.85, 20, 0.22 * answer.drum.renderer.radius);
      else if (hidden?.t) frameFor(0.8 * answerViewRadius(hidden.t));
    },
    frame(now) {
      const { h: cssH, dpr } = ctx.size();
      const t = ctx.sound.time(now);
      const reduced = ctx.reducedMotion();
      const c = ctx.ink;
      vp = viewProj(withParallax(cam, ctx.parallax()), hero);
      if (answer?.drum) ctx.drums.draw(answer.drum, vp, hero, cssH, t, { dpr, amplitude: reduced ? 0.5 : 1 });
      // The searches: one accent, three line styles; fading afterimages; a pulse when one converges.
      morphs.forEach((o, i) => {
        if (!o) return;
        const style = SEARCH_STYLES[i];
        const tr = trails[i] ?? [];
        while (tr.length && now - tr[0].at > TRAIL_MS) tr.shift();
        c.strokeStyle = rgba(COLORS.accent, 1);
        c.setLineDash([]);
        if (!reduced)
          for (const g of tr) {
            c.globalAlpha = 0.25 * (1 - (now - g.at) / TRAIL_MS);
            c.lineWidth = 1;
            path(g.pts, true, inHero);
            c.stroke();
          }
        const p = pulses.find((q) => q.i === i);
        const u = p ? (now - p.at) / DUR.slow : 1;
        c.globalAlpha = style.alpha;
        c.lineWidth = 2;
        c.setLineDash(style.dash);
        if (u < 1 && !reduced) {
          c.shadowColor = rgba(COLORS.accent, 1);
          c.shadowBlur = 18 * (1 - u);
          c.lineWidth = 2 + 4 * (1 - u);
        }
        path(o, true, inHero);
        c.stroke();
        c.shadowBlur = 0;
        c.globalAlpha = 1;
        c.setLineDash([]);
      });
      if (revealed && hidden) {
        // The true outline traces itself, in the hero and in the tile.
        const f = reduced ? 1 : tween(revealedAt, 1200, now);
        const n = Math.max(2, Math.round((f * revealed.length) / 2));
        c.strokeStyle = rgba(COLORS.truth, 0.95);
        c.lineWidth = 2;
        c.setLineDash([7, 6]);
        path(revealed.subarray(0, 2 * n), f >= 1, inHero);
        c.stroke();
        c.setLineDash([]);
        const o = hidden.outline;
        let R = 0;
        for (let i = 0; i < o.length; i++) R = Math.max(R, Math.abs(o[i]));
        const k = Math.min(tile.offsetWidth - 28, tile.offsetHeight - 70) / (2 * R);
        const cx = tile.offsetLeft + tile.offsetWidth - 14 - k * R, cy = tile.offsetTop + 12 + k * R;
        const m = Math.max(2, Math.round((f * o.length) / 2));
        c.lineWidth = 1.5;
        path(o.subarray(0, 2 * m), f >= 1, (x, y) => [cx + k * x, cy - k * y]);
        c.stroke();
      }
      // The label lives in the band reserved under the hero.
      const lx = hero.x + hero.w / 2, ly = hero.y + hero.h - LABEL_BAND + 8;
      if (!hidden?.drum) ctx.labels.set('hero', 'Tuning a hidden drum…', lx, ly);
      else if (answer) ctx.labels.set('hero', revealed ? `${answer.label} · dashed: the true outline` : answer.label, lx, ly, revealed ? '' : 'good');
      else if (morphs.length) ctx.labels.set('hero', 'Three searches reshaping a drum', lx, ly);
      else ctx.labels.set('hero', step === 1 ? 'Listen first: tap the hidden drum' : 'Ready to investigate', lx, ly);
      // Combs: the tile's own, and the mirror strip (the hidden drum above, the best search below).
      if (hidden?.drum) {
        ctx.sound.envelopes('hear-hidden', t, levels.hidden);
        tileComb.draw(ctx.canvas, cssH, dpr, ctx.drums.hdr, [{ lambdas: hidden.drum.data.lambdas, levels: levels.hidden, state: combState.tile }]);
        let lower: Comb | null = null;
        if (answer?.drum) {
          ctx.sound.envelopes('hear-answer', t, levels.answer);
          lower = { lambdas: answer.drum.data.lambdas, levels: levels.answer, state: combState.answer };
        } else {
          let b = -1;
          rms.forEach((r, i) => (b = lambdas[i] && (b < 0 || r < rms[b]) ? i : b));
          if (b >= 0) lower = { lambdas: lambdas[b]!, still: 0.45 };
        }
        ctx.strip.draw(ctx.canvas, cssH, dpr, ctx.drums.hdr, [{ lambdas: hidden.drum.data.lambdas, levels: levels.hidden, state: combState.hidden }, ...(lower ? [lower] : [])]);
      }
    },
    down(ev, x, y) {
      if (answer?.drum) ctx.drums.strikeAt(answer.drum, vp, hero, x, y, velocityOf(ev), ev.timeStamp);
    },
    move() {},
    up() {},
    shapes() {
      const out = morphs.filter((o): o is Float64Array => !!o).map((o) => projectAll(vp, hero, o));
      if (answer) out.push(projectAll(vp, hero, answer.outline));
      if (revealed) out.push(projectAll(vp, hero, revealed));
      return out;
    },
  };
}
