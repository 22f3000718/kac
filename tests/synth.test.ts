import { beforeAll, describe, expect, it } from 'vitest';
import { MasterBus } from '../src/audio/dsp/limiter';
import { makeDrumData, modeDamping, modeFrequencies, type DrumData } from '../src/audio/dsp/modal';
import { ModalSynth } from '../src/audio/dsp/synth';
import { locate } from '../src/geom/locate';
import type { Mesh } from '../src/spectral/mesh';
import { gwwMesh } from '../src/spectral/meshgen/gww';
import { rectangleMesh } from '../src/spectral/meshgen/rectangle';
import { mulberry32 } from '../src/spectral/rng';
import { solveDrum, type DrumSpectrum } from '../src/spectral/solve';
import { blackmanHarris, cents, dbfs, dtftMag, exactModalSum, spectralPeaks } from './audioHelpers';

const FS = 48000;
const A = 1.25;
const B = 1;

let mesh: Mesh;
let spec: DrumSpectrum;
let drum: DrumData;

beforeAll(() => {
  mesh = rectangleMesh(A, B, 60, 48); // 2989 vertices: live-play size
  spec = solveDrum(mesh, { nev: 40 });
  drum = makeDrumData(spec.values, spec.modes, spec.nVertices);
});

interface Hit {
  t: number;
  vertices: [number, number, number];
  weights: [number, number, number];
  velocity: number;
}

function hitAt(x: number, y: number, velocity = 1, t = 0): Hit {
  const h = locate(mesh, x, y);
  if (!h) throw new Error('point outside mesh');
  return { t, vertices: h.vertices, weights: h.weights, velocity };
}

// Renders in 128-frame blocks like the worklet, but strikes land on their exact sample.
function render(synth: ModalSynth, bus: MasterBus | null, hits: Hit[], seconds: number) {
  const n = Math.round(seconds * FS);
  const out = new Float64Array(n);
  const steals: number[] = [];
  const sorted = [...hits].sort((a, b) => a.t - b.t);
  let pos = 0;
  let next = 0;
  while (pos < n) {
    while (next < sorted.length && Math.round(sorted[next].t * FS) <= pos) {
      const h = sorted[next++];
      if (synth.strike(h.vertices, h.weights, h.velocity).stole) steals.push(pos);
    }
    let end = Math.min(n, pos + 128);
    if (next < sorted.length) end = Math.min(end, Math.max(pos + 1, Math.round(sorted[next].t * FS)));
    const block = out.subarray(pos, end);
    synth.render(block);
    bus?.process(block);
    pos = end;
  }
  return { out, steals };
}

function audibleModes(amps: Float64Array, freqs: Float64Array, count: number): number[] {
  let top = 0;
  for (const a of amps) top = Math.max(top, Math.abs(a));
  const idx: number[] = [];
  for (let k = 0; k < amps.length && idx.length < count; k++) if (Math.abs(amps[k]) >= 1e-3 * top && freqs[k] < 20000) idx.push(k);
  return idx;
}

describe('M2 modal synthesis on rendered buffers', () => {
  it('FFT peaks sit at f_n = PITCH_C sqrt(lambda_n) within 1 cent for the first 15 audible modes', () => {
    const synth = new ModalSynth(FS);
    synth.setDrum(drum);
    const hit = hitAt(0.37 * A, 0.29 * B);
    const amps = synth.strike(hit.vertices, hit.weights, hit.velocity).amplitudes;
    const freqs = modeFrequencies(drum.lambdas);
    const seconds = 4;
    const out = new Float64Array(seconds * FS);
    synth.render(out);
    const peaks = spectralPeaks(out, out.length, 1 << 20, FS, 20, 3000, 70);
    const modes = audibleModes(amps, freqs, 15);
    expect(modes.length).toBe(15);
    const rows: string[] = [];
    for (const k of modes) {
      let best = peaks[0];
      for (const p of peaks) if (Math.abs(p.f - freqs[k]) < Math.abs(best.f - freqs[k])) best = p;
      const c = cents(best.f, freqs[k]);
      rows.push(`mode ${String(k + 1).padStart(2)}  predicted ${freqs[k].toFixed(4).padStart(10)} Hz  peak ${best.f.toFixed(4).padStart(10)} Hz  ${c >= 0 ? '+' : ''}${c.toFixed(4)} cents  level ${best.db.toFixed(1)} dB`);
      expect(Math.abs(c)).toBeLessThan(1);
    }
    // No spurious lines: every peak of the output must also be a peak of the exact modal sum
    // sum_n a_n exp(-sigma_n t) sin(omega_n t). The exact sum itself has a few local maxima between modes, where the
    // skirts of strongly damped neighbouring lines interfere; those are a property of the signal, not the synth.
    const exact = exactModalSum(amps, freqs, modeDamping(freqs, synth.params.dampA, synth.params.dampB), FS, out.length);
    const exactPeaks = spectralPeaks(exact, exact.length, 1 << 20, FS, 20, 3000, 70);
    const spurious = peaks.filter((p) => !exactPeaks.some((q) => Math.abs(q.f - p.f) < 0.01 && Math.abs(q.db - p.db) < 0.1));
    const between = exactPeaks.filter((p) => !Array.from(freqs).some((f) => Math.abs(cents(p.f, f)) < 3));
    let diff = 0;
    let top = 0;
    for (let i = 0; i < out.length; i++) {
      diff = Math.max(diff, Math.abs(out[i] - exact[i]));
      top = Math.max(top, Math.abs(exact[i]));
    }
    console.log(
      `strike at (${(0.37 * A).toFixed(3)}, ${(0.29 * B).toFixed(3)}), f1 = ${freqs[0].toFixed(3)} Hz, 4 s, BH4 window, 2^20-point FFT\n${rows.join('\n')}\n` +
        `detected peaks (within 70 dB of max, 20-3000 Hz): ${peaks.length}, not in the exact modal sum: ${spurious.length}\n` +
        `exact modal sum: ${exactPeaks.length} peaks, ${between.length} of them between modes (skirt interference): ${between.map((p) => `${p.f.toFixed(1)} Hz ${p.db.toFixed(1)} dB`).join(', ')}\n` +
        `max |output - exact modal sum| = ${diff.toExponential(2)} (peak ${top.toFixed(3)})`,
    );
    expect(spurious.length).toBe(0);
    expect(peaks.length).toBe(exactPeaks.length);
    expect(diff / top).toBeLessThan(1e-9);
  });

  it('a strike on the nodal line of mode (2,1) puts it at least 40 dB below a strike at its antinode', () => {
    const k = 1; // second mode of the 1.25 x 1 rectangle is (m, n) = (2, 1), nodal line x = a / 2
    const N = drum.nModes;
    const phi = (v: number) => drum.rows[v * N + k];
    // Antinode: the vertex with the largest |phi_k|.
    let anti = 0;
    for (let v = 0; v < drum.nVertices; v++) if (Math.abs(phi(v)) > Math.abs(phi(anti))) anti = v;
    // Nodal point: zero of the P1 interpolant on a triangle edge, closest to (a/2, 0.37 b).
    const t = mesh.triangles;
    let best = { d: Infinity, vertices: [0, 0, 0] as [number, number, number], weights: [1, 0, 0] as [number, number, number], x: 0 };
    for (let e = 0; e < t.length; e += 3) {
      for (let s = 0; s < 3; s++) {
        const i = t[e + s];
        const j = t[e + ((s + 1) % 3)];
        const o = t[e + ((s + 2) % 3)];
        if (phi(i) * phi(j) >= 0) continue;
        const u = phi(i) / (phi(i) - phi(j));
        const x = (1 - u) * mesh.vertices[2 * i] + u * mesh.vertices[2 * j];
        const y = (1 - u) * mesh.vertices[2 * i + 1] + u * mesh.vertices[2 * j + 1];
        const d = Math.hypot(x - A / 2, y - 0.37 * B);
        if (d < best.d) best = { d, vertices: [i, j, o], weights: [1 - u, u, 0], x };
      }
    }
    const level = (h: Hit) => {
      const synth = new ModalSynth(FS);
      synth.setDrum(drum);
      const { out } = render(synth, null, [h], 2);
      const freqs = modeFrequencies(drum.lambdas);
      const w = blackmanHarris(out.length);
      return { kth: dtftMag(out, 0, w, freqs[k], FS), first: dtftMag(out, 0, w, freqs[0], FS) };
    };
    const atAnti = level({ t: 0, vertices: [anti, anti, anti], weights: [1, 0, 0], velocity: 1 });
    const atNode = level({ t: 0, vertices: best.vertices, weights: best.weights, velocity: 1 });
    const atLine = level(hitAt(A / 2, 0.37 * B));
    const rel = dbfs(atNode.kth / atAnti.kth);
    console.log(
      `mode 2 (2,1), f = ${modeFrequencies(drum.lambdas)[k].toFixed(3)} Hz\n` +
        `discrete nodal point x = ${best.x.toFixed(6)} (analytic line x = ${(A / 2).toFixed(6)})\n` +
        `mode 2 level, nodal strike vs antinode strike: ${rel.toFixed(1)} dB\n` +
        `mode 2 level, strike on the analytic line x = a/2: ${dbfs(atLine.kth / atAnti.kth).toFixed(1)} dB\n` +
        `mode 1 still sounds at the nodal strike: ${dbfs(atNode.first / atAnti.first).toFixed(1)} dB vs antinode strike`,
    );
    expect(rel).toBeLessThan(-40);
  });

  it('measured decay rate of each mode matches sigma_n = a + b omega_n^2 within 2%', () => {
    const synth = new ModalSynth(FS);
    synth.setDrum(drum);
    const hit = hitAt(0.37 * A, 0.29 * B);
    const amps = synth.strike(hit.vertices, hit.weights, hit.velocity).amplitudes;
    const struck = new Float64Array(Math.round(2.25 * FS));
    synth.render(struck);
    const freqs = modeFrequencies(drum.lambdas);
    const sigma = modeDamping(freqs, synth.params.dampA, synth.params.dampB);
    const N = drum.nModes;
    // Same window at two start times: for one decaying mode |X2| / |X1| = exp(-sigma * dt) exactly. With several
    // modes, the skirt of a strongly damped neighbour leaks in, so each mode is measured alone: a probe drum with the
    // same lambdas and rows = identity, where striking vertex k excites mode k only, through the same synth code path.
    const probe: DrumData = { lambdas: drum.lambdas, rows: new Float32Array(N * N), nModes: N, nVertices: N };
    for (let k = 0; k < N; k++) probe.rows[k * N + k] = 1;
    const dt = 0.25;
    const w = blackmanHarris(2 * FS);
    const measure = (x: Float64Array, k: number) => Math.log(dtftMag(x, 0, w, freqs[k], FS) / dtftMag(x, Math.round(dt * FS), w, freqs[k], FS)) / dt;
    const exact = exactModalSum(amps, freqs, sigma, FS, struck.length);
    const rows: string[] = [];
    for (const k of audibleModes(amps, freqs, 15)) {
      const solo = new ModalSynth(FS);
      solo.setDrum(probe);
      solo.strike([k, k, k], [1, 0, 0], 1);
      const out = new Float64Array(struck.length);
      solo.render(out);
      const err = measure(out, k) / sigma[k] - 1;
      const bias = measure(exact, k) / sigma[k] - 1;
      rows.push(
        `mode ${String(k + 1).padStart(2)}  f ${freqs[k].toFixed(2).padStart(8)} Hz  sigma ${sigma[k].toFixed(4).padStart(8)}/s  measured alone ${measure(out, k).toFixed(4).padStart(8)}/s  err ${(100 * err).toFixed(5)}%  ` +
          `T60 ${(Math.log(1000) / sigma[k]).toFixed(3)} s  | same estimator on the exact full strike: ${(100 * bias).toFixed(3)}%`,
      );
      expect(Math.abs(err)).toBeLessThan(0.02);
    }
    // The full strike decays exactly as the modal sum: the output equals sum_n a_n exp(-sigma_n t) sin(omega_n t).
    let diff = 0;
    let top = 0;
    for (let i = 0; i < struck.length; i++) {
      diff = Math.max(diff, Math.abs(struck[i] - exact[i]));
      top = Math.max(top, Math.abs(exact[i]));
    }
    console.log(`decay, a = ${synth.params.dampA}/s, b = ${synth.params.dampB} s\n${rows.join('\n')}\nfull strike, 2.25 s: max |output - exact modal sum| / peak = ${(diff / top).toExponential(2)}`);
    expect(diff / top).toBeLessThan(1e-9);
  });

  it('20 strikes within 1 s: no sample above -0.3 dBFS and no clicks while voices are stolen', () => {
    const rnd = mulberry32(7);
    const hits: Hit[] = [];
    const t = mesh.triangles;
    for (let i = 0; i < 20; i++) {
      const tri = Math.floor(rnd() * (t.length / 3));
      const r1 = Math.sqrt(rnd());
      const r2 = rnd();
      const w: [number, number, number] = [1 - r1, r1 * (1 - r2), r1 * r2];
      let time = i * 0.048 + 0.01 * rnd();
      if (i === 11 || i === 12) time = hits[10].t + 0.001 * (i - 10); // three strikes within 2 ms
      hits.push({ t: time, vertices: [t[3 * tri], t[3 * tri + 1], t[3 * tri + 2]], weights: w, velocity: 0.7 + 0.3 * rnd() });
    }
    // Worst case: 20 full-velocity strikes on the loudest vertex with the hardest stick the UI allows (0.25 ms
    // contact, so the strike filter passes every mode almost unattenuated). The worklet starts every strike that
    // arrives within one 128-frame quantum on the same sample, so two bursts of three land together and add coherently.
    const HARDEST = 0.25;
    let hot = 0;
    let hotLevel = 0;
    for (let v = 0; v < drum.nVertices; v++) {
      let e = 0;
      for (let n = 0; n < drum.nModes; n++) e += drum.rows[v * drum.nModes + n] ** 2;
      if (e > hotLevel) [hot, hotLevel] = [v, e];
    }
    const hammer: Hit[] = hits.map((h, i) => ({
      t: i === 11 || i === 12 ? hits[10].t : i === 16 || i === 17 ? hits[15].t : h.t,
      vertices: [hot, hot, hot],
      weights: [1, 0, 0],
      velocity: 1,
    }));

    const fMax = modeFrequencies(drum.lambdas)[drum.nModes - 1];
    const run = (seq: Hit[], maxVoices: number, fadeMs?: number, contactMs?: number) => {
      const opts = { maxVoices, ...(fadeMs === undefined ? {} : { fadeMs }), ...(contactMs === undefined ? {} : { contactMs }) };
      const synth = new ModalSynth(FS, opts);
      synth.setDrum(drum);
      const raw = render(synth, null, seq, 2);
      const synth2 = new ModalSynth(FS, opts);
      synth2.setDrum(drum);
      const { out } = render(synth2, new MasterBus(FS), seq, 2);
      const x = raw.out.map((v) => v * synth.params.masterGain); // the linear mix entering the bus
      let peak = 0;
      let rawPeak = 0;
      for (let i = 0; i < out.length; i++) {
        peak = Math.max(peak, Math.abs(out[i]));
        rawPeak = Math.max(rawPeak, Math.abs(x[i]));
      }
      // Bernstein: a signal band-limited to fMax with peak P has |y[i+1] - y[i]| <= 2 pi fMax P / fs.
      // A larger jump needs content above every mode, i.e. a discontinuity: a click. Steals act on the linear mix,
      // so the check runs there; the limiter is nonlinear and under overload adds content above fMax by design.
      const bound = (2 * Math.PI * fMax * rawPeak) / FS;
      const fadeLen = Math.round(((fadeMs ?? synth.params.fadeMs) / 1000) * FS);
      let stealJump = 0;
      for (const s of raw.steals) for (let i = Math.max(0, s - 1); i < Math.min(x.length - 1, s + fadeLen + 2); i++) stealJump = Math.max(stealJump, Math.abs(x[i + 1] - x[i]));
      let anyJump = 0;
      for (let i = 0; i + 1 < x.length; i++) anyJump = Math.max(anyJump, Math.abs(x[i + 1] - x[i]));
      let outJump = 0;
      for (let i = 0; i + 1 < out.length; i++) outJump = Math.max(outJump, Math.abs(out[i + 1] - out[i]));
      return { peak, rawPeak, bound, stealJump, anyJump, outJump, outBound: (2 * Math.PI * fMax * peak) / FS, steals: raw.steals.length };
    };
    const ceiling = 10 ** (-0.3 / 20);
    const cases = [
      { name: 'random, cap 16 (default)', r: run(hits, 16) },
      { name: 'random, cap 4', r: run(hits, 4) },
      { name: 'random, cap 64 (no steals)', r: run(hits, 64) },
      { name: 'hammer, cap 16, hardest stick', r: run(hammer, 16, undefined, HARDEST) },
      { name: 'hammer, cap 4, hardest stick', r: run(hammer, 4, undefined, HARDEST) },
      { name: 'CONTROL random, cap 4, hard cut', r: run(hits, 4, 0) },
    ];
    console.log(
      `20 strikes in 1 s, highest mode ${fMax.toFixed(1)} Hz, ceiling -0.3 dBFS = ${ceiling.toFixed(4)}\n` +
        cases
          .map(
            ({ name, r }) =>
              `${name.padEnd(32)} steals ${String(r.steals).padStart(2)}  without limiter ${dbfs(r.rawPeak).toFixed(2).padStart(6)} dBFS  output ${dbfs(r.peak).toFixed(2).padStart(6)} dBFS  ` +
              `mix into bus, max jump: steal windows ${r.stealJump.toFixed(5)}, anywhere ${r.anyJump.toFixed(5)}, Bernstein bound ${r.bound.toFixed(5)}  |  after limiter: max jump ${r.outJump.toFixed(5)}, bound at output peak ${r.outBound.toFixed(5)}`,
          )
          .join('\n'),
    );
    for (const { r } of cases.slice(0, 5)) expect(r.peak).toBeLessThanOrEqual(ceiling);
    // The ceiling test means something only if the bus would have clipped without the limiter.
    expect(cases[3].r.rawPeak).toBeGreaterThan(1);
    expect(cases[4].r.rawPeak).toBeGreaterThan(1);
    expect(cases[0].r.steals).toBeGreaterThan(0);
    expect(cases[1].r.steals).toBeGreaterThan(cases[0].r.steals);
    expect(cases[2].r.steals).toBe(0);
    for (const i of [0, 1, 3, 4]) expect(cases[i].r.stealJump).toBeLessThan(cases[i].r.bound);
    // The detector has teeth: cutting voices without a fade does exceed the bound.
    expect(cases[5].r.stealJump).toBeGreaterThan(cases[5].r.bound);
  });

  it('realistic play, hardest stick, 30 s: limiter gain reduction under 1 dB and no clicks at the output', () => {
    // Human tapping: inter-onset intervals 150 to 500 ms, with 30% fast flams and rolls at 70 to 150 ms (up to
    // ~14 taps/s), uniformly random points over the membrane, velocity 0.5 to 1, 0.25 ms contact.
    const SECONDS = 30;
    const rnd = mulberry32(2026);
    const t = mesh.triangles;
    const areas = new Float64Array(t.length / 3);
    let total = 0;
    for (let e = 0; e < areas.length; e++) {
      const [a, b, c] = [t[3 * e], t[3 * e + 1], t[3 * e + 2]];
      const v = mesh.vertices;
      total += Math.abs((v[2 * b] - v[2 * a]) * (v[2 * c + 1] - v[2 * a + 1]) - (v[2 * c] - v[2 * a]) * (v[2 * b + 1] - v[2 * a + 1]));
      areas[e] = total;
    }
    const hits: Hit[] = [];
    for (let time = 0.05; time < SECONDS - 0.5; time += rnd() < 0.3 ? 0.07 + 0.08 * rnd() : 0.15 + 0.35 * rnd()) {
      const target = rnd() * total;
      let lo = 0;
      let hi = areas.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (areas[mid] < target) lo = mid + 1;
        else hi = mid;
      }
      const r1 = Math.sqrt(rnd());
      const r2 = rnd();
      hits.push({ t: time, vertices: [t[3 * lo], t[3 * lo + 1], t[3 * lo + 2]], weights: [1 - r1, r1 * (1 - r2), r1 * r2], velocity: 0.5 + 0.5 * rnd() });
    }
    const params = { contactMs: 0.25 };
    const synth = new ModalSynth(FS, params);
    synth.setDrum(drum);
    const mix = render(synth, null, hits, SECONDS).out;
    for (let i = 0; i < mix.length; i++) mix[i] *= synth.params.masterGain;
    const synth2 = new ModalSynth(FS, params);
    synth2.setDrum(drum);
    const { out, steals } = render(synth2, new MasterBus(FS), hits, SECONDS);

    // Gain reduction = the bus's instantaneous gain out / (mix entering the bus), where the mix is audible.
    let grDb = 0;
    let grSamples = 0;
    let peakIn = 0;
    let peakOut = 0;
    for (let i = 0; i < out.length; i++) {
      peakIn = Math.max(peakIn, Math.abs(mix[i]));
      peakOut = Math.max(peakOut, Math.abs(out[i]));
      if (Math.abs(mix[i]) < 1e-3) continue;
      const g = -dbfs(out[i] / mix[i]);
      if (g > 1e-9) grSamples++;
      grDb = Math.max(grDb, g);
    }
    const fMax = modeFrequencies(drum.lambdas)[drum.nModes - 1];
    const bound = (2 * Math.PI * fMax * peakOut) / FS;
    let jump = 0;
    for (let i = 0; i + 1 < out.length; i++) jump = Math.max(jump, Math.abs(out[i + 1] - out[i]));
    console.log(
      `realistic play: ${hits.length} taps in ${SECONDS} s (${(hits.length / SECONDS).toFixed(1)}/s), ${steals.length} steals, contact 0.25 ms\n` +
        `mix into bus peak ${dbfs(peakIn).toFixed(2)} dBFS, output peak ${dbfs(peakOut).toFixed(2)} dBFS, ` +
        `max gain reduction ${grDb.toFixed(3)} dB (${((100 * grSamples) / out.length).toFixed(2)}% of samples reduced)\n` +
        `output max jump ${jump.toFixed(5)}, Bernstein bound at output peak ${bound.toFixed(5)} (ratio ${(jump / bound).toFixed(3)})`,
    );
    expect(grDb).toBeLessThan(1);
    expect(jump).toBeLessThan(bound);
  });

  it('scaling a shape by k divides every frequency by k (solver and synthesizer)', () => {
    // FEM is exactly scale-covariant: K is invariant and M scales by k^2, so lambda_n(k) = lambda_n / k^2.
    const base = gwwMesh('A', 12);
    const one = solveDrum(base, { nev: 40 });
    const f1 = modeFrequencies(one.values);
    const rows: string[] = [];
    for (const k of [0.6, 1.7]) {
      const scaled = { vertices: base.vertices.map((x) => k * x), triangles: base.triangles };
      const sk = solveDrum(scaled, { nev: 40 });
      const fk = modeFrequencies(sk.values);
      let worst = 0;
      for (let n = 0; n < 40; n++) worst = Math.max(worst, Math.abs((fk[n] * k) / f1[n] - 1));
      rows.push(`k = ${k}: f_1 ${f1[0].toFixed(4)} -> ${fk[0].toFixed(4)} Hz, worst |k f_n(k) / f_n - 1| over 40 modes ${worst.toExponential(2)}`);
      expect(worst).toBeLessThan(1e-8);
      // Both drums ring together in one synthesizer, each at its own pitch.
      const s2 = new ModalSynth(FS);
      s2.loadDrum('k1', makeDrumData(one.values, one.modes, one.nVertices));
      s2.loadDrum('kk', makeDrumData(sk.values, sk.modes, sk.nVertices));
      const v = base.triangles;
      s2.strike([v[30], v[31], v[32]], [0.3, 0.3, 0.4], 1, 'k1');
      s2.strike([v[30], v[31], v[32]], [0.3, 0.3, 0.4], 1, 'kk');
      const out = new Float64Array(2 * FS);
      s2.render(out);
      const peaks = spectralPeaks(out, out.length, 1 << 18, FS, 30, 1000, 40);
      for (const f of [f1[0], fk[0]]) expect(Math.min(...peaks.map((p) => Math.abs(cents(p.f, f))))).toBeLessThan(1);
    }
    console.log(`scale test on GWW drum A, ${one.nVertices} vertices\n${rows.join('\n')}`);
  });

  it('voices are capped and released once they decay below audibility', () => {
    const synth = new ModalSynth(FS, { maxVoices: 5 });
    synth.setDrum(drum);
    const hit = hitAt(0.3, 0.3);
    for (let i = 0; i < 12; i++) {
      synth.strike(hit.vertices, hit.weights, 1);
      expect(synth.soundingVoices).toBeLessThanOrEqual(5);
    }
    const buf = new Float64Array(128);
    for (let i = 0; i < 12 * FS / 128; i++) synth.render(buf);
    expect(synth.activeVoices).toBe(0);
  });
});

describe('master bus limiter', () => {
  it('is bit-transparent below its threshold', () => {
    const bus = new MasterBus(FS, { gain: 1 });
    const x = Float64Array.from({ length: 4800 }, (_, i) => 0.3 * Math.sin(i / 10));
    const y = x.slice();
    bus.process(y);
    for (let i = 0; i < x.length; i++) expect(y[i]).toBe(x[i]);
  });

  it('never exceeds its ceiling, even for a +40 dB overload', () => {
    const bus = new MasterBus(FS, { gain: 1 });
    const y = Float64Array.from({ length: 48000 }, (_, i) => 100 * Math.sin(i / 7) * Math.exp(-i / 20000));
    bus.process(y);
    for (const v of y) expect(Math.abs(v)).toBeLessThan(10 ** (-0.3 / 20));
  });
});
