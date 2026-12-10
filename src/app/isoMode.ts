import { DrumJobs } from '../draw/jobs';
import type { DrumJobDone } from '../draw/protocol';
import { perimeter, signedArea } from '../geom/polygon';
import { checkCandidates, decoyRectangle, lineup, VERDICT_TEXT, type InvestigatorEnv } from '../investigator/investigate';
import { InvestigatorPanel } from '../investigator/panel';
import { REFERENCE_SEED, SCORING_SEED } from '../investigator/reference';
import gwwReplayData from '../mystery/gwwReplay.json';
import type { Mat4 } from '../render/gl';
import { gwwPolygon } from '../spectral/meshgen/gww';
import { mulberry32 } from '../spectral/rng';
import { fitView, PARALLAX_MAX, project, projectAll, viewProj, withParallax, type Cam, type Rect } from './camera';
import { COLORS, rgba, splitRect, type Ctx, type IsoApi, type Mode } from './context';
import { velocityOf, type Drum } from './drums';
import { poolSize, SpectrumPool } from './pools';
import type { Comb } from './strip';

interface GwwReplay {
  target: number[];
  runs: { from: 'A' | 'B'; start: number[]; frames: { phase: string; iter: number; rms: number; polygon: number[] }[]; final: number[]; lambdas: number[]; rms: number; shapeErrorA: number; shapeErrorB: number }[];
}
type View = 'pair' | 'gww' | 'decoy';
type Done = DrumJobDone & { ok: true };

const FRAME_MS = 200;
const LABEL_BAND = 36;
const DRIFT_S = 26; // period of the pair's slow shared camera drift

// The isospectral drums. "The pair": the two recorded searches for drum B's spectrum settle on two different outlines,
// then both drums can be played, alone or together. "Which drums fit?" and "With a decoy": a hidden drum's spectrum
// against candidate outlines, in random order with neutral labels.
export function createIsoMode(ctx: Ctx): Mode {
  const replay = gwwReplayData as GwwReplay;
  const st = ctx.state.iso;
  const jobs = new DrumJobs();
  let spectra: SpectrumPool | null = null; // started on the first candidate check
  const box = Object.assign(document.createElement('div'), { className: 'side-box', hidden: true });
  ctx.side.append(box);
  const pairBox = document.createElement('div');
  pairBox.className = 'side-box';
  const checkBox = document.createElement('div');
  checkBox.className = 'side-box';
  box.append(pairBox, checkBox);
  const panel = new InvestigatorPanel(checkBox);
  const btn = {
    both: document.getElementById('strike-both') as HTMLButtonElement,
    reveal: document.getElementById('iso-reveal') as HTMLButtonElement,
    listen: document.getElementById('iso-listen') as HTMLButtonElement,
    replay: document.getElementById('replay') as HTMLButtonElement,
  };
  const segs = [...document.querySelectorAll<HTMLButtonElement>('#ctl-iso .seg button')];
  let view: View = 'pair';
  let rects: Rect[] = [];
  let cams: Cam[] = [];
  let vps: Mat4[] = [new Float32Array(16), new Float32Array(16)];
  const pair: (Drum | null)[] = [null, null];
  let t0 = 0;
  let finishing = false;
  let started = false;
  let lastHit: Drum | null = null;
  const levels = [new Float32Array(64), new Float32Array(64)];
  const combState = [{ peak: 0 }, { peak: 0 }];
  let check: { kind: 'gww' | 'decoy'; hidden: Drum | null; hiddenOutline: Float64Array; t: Float64Array | null; cands: { label: string; outline: Float64Array; drum: Drum | null; fits: boolean | null; isHidden: boolean }[]; shown: boolean } | null = null;
  let gen = 0;
  const results = new Map<Float64Array, Done>();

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

  const pairPanel = () => {
    const rows = replay.target.slice(0, 10).map((t, n) => `<tr><td>${n + 1}</td><td>${t.toFixed(4)}</td><td>${replay.runs[0].lambdas[n].toFixed(4)}</td><td>${replay.runs[1].lambdas[n].toFixed(4)}</td></tr>`);
    pairBox.innerHTML = `<div class="inv-head">Two drums, one sound</div><div class="inv-body">
      <p class="lead">These two drums have different shapes and exactly the same notes.</p>
      <p>Tap each one, or strike both: their lines in the strip below light up in the same places.</p>
      <p class="dim">Gordon, Webb and Wolpert found them in 1992, answering Mark Kac's question: you cannot always hear the shape of a drum.</p>
      <div class="m">
        <div class="inv-sec">How they were found here</div>
        <p class="dim">Both searches chase the spectrum of drum B (its first 20 eigenvalues). The one started near A settles on A, not B: A satisfies B's spectrum. The one started near B settles on B.</p>
        <div class="inv-sec">First eigenvalues λₙ</div>
        <table class="iso-table"><tr><th>n</th><th>target (B)</th><th>found from A</th><th>found from B</th></tr>${rows.join('')}</table>
        <p class="dim">Final residuals ${replay.runs.map((r) => r.rms.toExponential(1)).join(' and ')} (rms relative, on meshes where the two drums are exactly isospectral as discrete problems); the two outlines differ by ${(100 * replay.runs[0].shapeErrorB).toFixed(0)}% of their area.</p>
      </div></div>`;
  };

  const layout = () => {
    const s = ctx.stageRect();
    rects = splitRect(s, 2, s.w < 640);
    const shapes = view === 'pair' ? replay.runs.map((r) => r.final) : (check?.cands.map((c) => Array.from(c.outline)) ?? []);
    if (shapes.length !== 2) return;
    // One scale for both: the drums have the same area, and the camera should not hide that.
    const band = (r: Rect) => ({ ...r, h: r.h - LABEL_BAND });
    // Padding leaves room for the slow drift and the pointer parallax.
    const wob = PARALLAX_MAX + (view === 'pair' ? 0.06 : 0);
    const fits = shapes.map((o, i) => fitView(band(rects[i]), o, 0.85, 24, 0.22 * centre(o)[2], undefined, wob));
    const dist = Math.max(...fits.map((c) => c.dist));
    cams = shapes.map((o, i) => fitView(band(rects[i]), o, 0.85, 24, 0.22 * centre(o)[2], dist, wob));
  };

  const startReplay = () => {
    t0 = performance.now() - (ctx.reducedMotion() ? 1e9 : 0);
    st.done = false;
    finishing = false;
    for (let i = 0; i < 2; i++) {
      if (pair[i]) ctx.drums.drop(`iso-${i}`);
      pair[i] = null;
    }
    btn.both.disabled = true;
    ctx.status('replay: both searches chase the spectrum of drum B');
  };

  const finishReplay = async () => {
    if (finishing) return;
    finishing = true;
    for (let i = 0; i < 2; i++) {
      const o = Float64Array.from(replay.runs[i].final);
      const r = await jobs.run('fine', o, 40, 1, 'ear');
      if (!r.ok) continue;
      pair[i] = ctx.drums.install(`iso-${i}`, r, o);
    }
    st.done = true;
    btn.both.disabled = false;
    ctx.status('same spectrum, two shapes');
  };

  const replayAt = (i: number, now: number): { poly: Float64Array; done: boolean } => {
    const r = replay.runs[i];
    const f = Math.max(0, (now - t0) / FRAME_MS);
    const seq = [r.start, ...r.frames.map((fr) => fr.polygon)];
    const k = Math.floor(f);
    if (k >= seq.length - 1) return { poly: Float64Array.from(r.final), done: true };
    const u = f - k;
    return { poly: Float64Array.from(seq[k], (x, j) => x + u * (seq[k + 1][j] - x)), done: false };
  };

  const env = (g: number): InvestigatorEnv => ({
    search: () => Promise.reject(new Error('candidate checks do not search')),
    spectrum: async (o, corners) => {
      if (g !== gen) throw new Error('cancelled');
      const r = await spectra!.solve(o, corners, SCORING_SEED);
      results.set(o, r);
      return r.values;
    },
  });

  const dropCheck = () => ctx.drums.dropAll((id) => !id.startsWith('iso-cand') && id !== 'iso-hidden');

  const startCheck = async (kind: 'gww' | 'decoy') => {
    const g = ++gen;
    spectra ??= new SpectrumPool(poolSize(3));
    spectra.cancelAll();
    dropCheck();
    lastHit = null;
    const hiddenOutline = gwwPolygon(kind === 'gww' ? 'B' : 'A');
    const A = gwwPolygon('A');
    const outlines = kind === 'gww' ? [A, gwwPolygon('B')] : [A, decoyRectangle(A)];
    const hiddenSource = kind === 'gww' ? 1 : 0;
    const { candidates, source } = lineup(outlines, mulberry32(Number(new URLSearchParams(location.search).get('order') ?? Date.now() % 100000)));
    check = { kind, hidden: null, hiddenOutline, t: null, cands: candidates.map((c, i) => ({ label: c.label, outline: c.outline, drum: null, fits: null, isHidden: source[i] === hiddenSource })), shown: false };
    st.check = { kind, done: false, verdict: null, fits: [], error: '' };
    btn.reveal.disabled = true;
    btn.listen.disabled = true;
    layout();
    panel.reset(kind === 'gww' ? 'Which drums fit?' : 'With a decoy', `The hidden drum's spectrum against ${candidates.length} candidate outlines, in random order with neutral labels. A candidate fits when its first 20 eigenvalues match to 0.1% rms; the hidden drum's own spectrum comes from a separate reference mesh, so no candidate matches exactly.`, kind === 'gww' ? 'A hidden drum made a sound. Which of these two outlines could have made it?' : 'A hidden drum made a sound. One candidate is a rectangle with the same area and perimeter as the other outline.');
    for (const c of candidates) panel.pending(c.label);
    ctx.status('tuning the hidden drum…');
    const r = await jobs.run('fine', hiddenOutline, 40, SCORING_SEED, 'ear');
    if (g !== gen || !r.ok || !check) return;
    check.hidden = ctx.drums.install('iso-hidden', r, hiddenOutline);
    const ref = await jobs.run('fine', hiddenOutline, 40, REFERENCE_SEED, 'ear');
    if (g !== gen || !ref.ok || !check) return;
    check.t = ref.values;
    btn.listen.disabled = false;
    ctx.status('checking the candidates against its spectrum');
    try {
      const report = await checkCandidates(check.t, candidates, env(g), (e) => {
        if (g !== gen || !check) return;
        if (e.type === 'candidate') {
          panel.candidate(e.fitted);
          const i = check.cands.findIndex((x) => x.label === e.fitted.id);
          check.cands[i].fits = e.fitted.fits;
          const res = results.get(check.cands[i].outline);
          if (res) check.cands[i].drum = ctx.drums.install(`iso-cand${i}`, res, check.cands[i].outline);
          st.check!.fits.push(e.fitted.fits);
        } else if (e.type === 'estimates') panel.estimates(e.estimates);
        else if (e.type === 'conclusion') panel.conclusion(e.conclusion);
      });
      if (g !== gen) return;
      Object.assign(st.check!, { done: true, verdict: report.verdict });
      ctx.sheet(`${VERDICT_TEXT[report.verdict]} · tap for details`);
      btn.reveal.disabled = false;
      ctx.status(`${VERDICT_TEXT[report.verdict]}. Reveal shows which candidate is the hidden drum.`);
    } catch (e) {
      if (g !== gen) return;
      Object.assign(st.check!, { done: true, error: e instanceof Error ? e.message : String(e) });
    }
  };

  const reveal = () => {
    if (!check) return;
    check.shown = true;
    panel.truth(Math.abs(signedArea(check.hiddenOutline)), perimeter(check.hiddenOutline));
    const h = check.cands.find((c) => c.isHidden)!;
    panel.mark(h.label, 'Reveal: this is the hidden drum.');
    ctx.status(`the hidden drum is ${h.label}${check.cands.every((c) => c.fits) ? '; the other candidate fits its spectrum just as well' : ''}`);
  };

  const setView = (v: View) => {
    const changed = v !== view || (v !== 'pair' && !check);
    view = v;
    st.view = v;
    segs.forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === v)));
    pairBox.hidden = v !== 'pair';
    checkBox.hidden = v === 'pair';
    btn.both.hidden = v !== 'pair';
    btn.replay.hidden = v !== 'pair';
    btn.reveal.hidden = v === 'pair';
    btn.listen.hidden = v === 'pair';
    ctx.strip.setMirror(true, v === 'pair' ? ['drum A', 'drum B'] : ['mystery drum', 'candidate']);
    if (v === 'pair') ctx.explain('pair', 'Two different shapes. Press Strike both and compare their notes in the strip.');
    else ctx.explain('candidates', 'A mystery drum made a sound: which of these outlines could have made it?');
    ctx.sheet(v === 'pair' ? 'Two drums, one sound' : 'Checking the candidates…');
    if (v === 'pair') {
      gen++;
      check = null;
      st.check = null;
      spectra?.cancelAll();
      dropCheck();
      layout();
    } else if (changed) void startCheck(v);
    else layout();
  };
  segs.forEach((b) => (b.onclick = () => setView(b.dataset.view as View)));
  btn.replay.onclick = startReplay;
  btn.reveal.onclick = reveal;
  btn.listen.onclick = () => {
    void ctx.sound.start();
    if (check?.hidden) void ctx.drums.strikeThree(check.hidden);
  };
  let both = 0;
  const strikeBoth = () => {
    void ctx.sound.start();
    if (pair[0] && pair[1]) both++;
    const now = performance.now();
    // Both at once, each at the same spot relative to its inscribed circle.
    for (const d of pair) if (d) ctx.drums.strikeWorld(d, d.center[0] + 0.3 * d.size, d.center[1] + 0.2 * d.size, 0.9, now);
  };
  btn.both.onclick = strikeBoth;
  const api: IsoApi = {
    view: (v) => {
      if (!started) {
        started = true;
        setView(v);
        startReplay();
      } else setView(v);
    },
    ready: () => !!(pair[0] && pair[1]),
    strikeBoth,
    bothStrikes: () => both,
  };

  return {
    enter() {
      ctx.side.hidden = false;
      box.hidden = false;
      ctx.hint(null);
      pairPanel();
      if (!started) {
        started = true;
        setView('pair');
        startReplay();
      } else setView(view);
    },
    exit() {
      box.hidden = true;
      ctx.side.hidden = true;
      ctx.strip.setMirror(false);
    },
    layout,
    frame(now) {
      const { h: cssH, dpr } = ctx.size();
      const t = ctx.sound.time(now);
      const c = ctx.ink;
      const reduced = ctx.reducedMotion();
      const par = ctx.parallax();
      const drift = view === 'pair' && !reduced ? 0.06 * Math.sin((2 * Math.PI * now) / 1000 / DRIFT_S) : 0;
      vps = cams.map((cam, i) => viewProj(withParallax({ ...cam, yaw: (cam.yaw ?? 0) + drift }, par), rects[i]));
      const label = (i: number, text: string, cls = '') => ctx.labels.set(`iso${i}`, text, rects[i].x + rects[i].w / 2, rects[i].y + rects[i].h - LABEL_BAND + 8, cls);
      const outline = (o: ArrayLike<number>, i: number) => {
        c.strokeStyle = rgba(COLORS.accent, 0.95);
        c.lineWidth = 2;
        c.beginPath();
        for (let k = 0; k < o.length; k += 2) {
          const [x, y] = project(vps[i], rects[i], o[k], o[k + 1]);
          if (k === 0) c.moveTo(x, y);
          else c.lineTo(x, y);
        }
        c.closePath();
        c.stroke();
      };
      if (cams.length < 2) return;
      if (view === 'pair') {
        let all = true;
        for (let i = 0; i < 2; i++) {
          const s = replayAt(i, now);
          all &&= s.done;
          const d = pair[i];
          const from = replay.runs[i].from;
          if (d && s.done) ctx.drums.draw(d, vps[i], rects[i], cssH, t, { dpr, amplitude: reduced ? 0.5 : 1 });
          else outline(s.poly, i);
          label(i, s.done ? `Drum ${from}` : `Searching from near ${from}…`);
        }
        if (all) void finishReplay();
        if (pair[0] && pair[1]) {
          const combs: Comb[] = pair.map((d, i) => {
            ctx.sound.envelopes(d!.id, t, levels[i]);
            return { lambdas: d!.data.lambdas, levels: levels[i], state: combState[i] };
          });
          ctx.strip.draw(ctx.canvas, cssH, dpr, ctx.drums.hdr, combs);
        }
        return;
      }
      if (!check) return;
      const shown = check.shown;
      check.cands.forEach((k, i) => {
        if (k.drum) ctx.drums.draw(k.drum, vps[i], rects[i], cssH, t, { dpr, amplitude: reduced ? 0.5 : 1 });
        else outline(k.outline, i);
        const name = k.label.charAt(0).toUpperCase() + k.label.slice(1);
        const v = k.fits === null ? 'checking…' : k.fits ? 'Fits (within mesh error)' : 'Does not fit';
        label(i, `${name} · ${v}${shown && k.isHidden ? ' · the hidden drum' : ''}`, shown && k.isHidden ? 'truth' : k.fits ? 'good' : '');
      });
      if (check.hidden) {
        ctx.sound.envelopes('iso-hidden', t, levels[0]);
        const combs: Comb[] = [{ lambdas: check.hidden.data.lambdas, levels: levels[0], state: combState[0] }];
        const d = lastHit ?? check.cands.find((k) => k.drum)?.drum ?? null;
        if (d) {
          ctx.sound.envelopes(d.id, t, levels[1]);
          combs.push({ lambdas: d.data.lambdas, levels: levels[1], state: combState[1] });
        }
        ctx.strip.draw(ctx.canvas, cssH, dpr, ctx.drums.hdr, combs);
      }
    },
    down(ev, x, y) {
      const drums = view === 'pair' ? pair : (check?.cands.map((k) => k.drum) ?? []);
      drums.forEach((d, i) => {
        const r = rects[i];
        if (d && r && x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h && ctx.drums.strikeAt(d, vps[i], r, x, y, velocityOf(ev), ev.timeStamp)) lastHit = d;
      });
    },
    move() {},
    up() {},
    api,
    shapes() {
      if (cams.length < 2) return [];
      if (view === 'pair') return replay.runs.map((r, i) => projectAll(vps[i], rects[i], r.final));
      return check ? check.cands.map((k, i) => projectAll(vps[i], rects[i], k.outline)) : [];
    },
  };
}
