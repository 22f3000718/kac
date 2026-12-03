import { beforeAll, describe, expect, it } from 'vitest';
import { DrumEngine } from '../src/audio/dsp/engine';
import { makeDrumData, modeFrequencies, type DrumData } from '../src/audio/dsp/modal';
import type { ToWorklet } from '../src/audio/messages';
import { PointLocator } from '../src/geom/locator';
import type { Mesh } from '../src/spectral/mesh';
import { gwwMesh } from '../src/spectral/meshgen/gww';
import { rectangleMesh } from '../src/spectral/meshgen/rectangle';
import { mulberry32 } from '../src/spectral/rng';
import { solveDrum } from '../src/spectral/solve';
import { F_VIS, VisualVoices } from '../src/visual/voices';

const FS = 48000;
const FRAME = 1 / 60;
const drums: Record<string, { mesh: Mesh; data: DrumData }> = {};

beforeAll(() => {
  for (const [id, mesh] of [
    ['square', rectangleMesh(1, 1, 40, 40)],
    ['gwwA', gwwMesh('A', 14)],
  ] as const) {
    const s = solveDrum(mesh, { nev: 40 });
    drums[id] = { mesh, data: makeDrumData(s.values, s.modes, s.nVertices) };
  }
});

describe('visual state mirrors the audio engine', () => {
  it('per-voice, per-mode envelopes match the synth within one frame, through steals, bursts and a damping change', () => {
    const engine = new DrumEngine(FS);
    const visual = new VisualVoices(FS);
    const rnd = mulberry32(3);
    const send = (m: ToWorklet, at: number) => {
      engine.post(m);
      // The main thread computes its visual state from the same events, at send time.
      if (m.type === 'drum') visual.loadDrum(m.id, { lambdas: m.lambdas, rows: m.rows, nModes: m.nModes, nVertices: m.nVertices });
      else if (m.type === 'params') visual.setParams(m.params, at);
      else if (m.type === 'unload') visual.unloadDrum(m.id);
      else visual.prepare(m.id, m.drum, m.vertices, m.weights, m.velocity);
    };
    for (const [id, d] of Object.entries(drums)) send({ type: 'drum', id, ...d.data }, 0);
    const locators = Object.fromEntries(Object.entries(drums).map(([id, d]) => [id, new PointLocator(d.mesh)]));

    // Events: 60 strikes over 3 s on both drums, including a 6-strike burst inside one quantum; maxVoices drops
    // to 4 at 1.2 s (forcing many steals) and the damping changes at 1.7 s while voices ring.
    type Ev = { t: number; m: ToWorklet };
    const events: Ev[] = [];
    let id = 0;
    for (let i = 0; i < 60; i++) {
      const drum = rnd() < 0.5 ? 'square' : 'gwwA';
      const mesh = drums[drum].mesh;
      let hit = null;
      while (!hit) hit = locators[drum].locate(mesh.vertices[2 * Math.floor(rnd() * mesh.vertices.length / 2)] + 0.01 * (rnd() - 0.5), mesh.vertices[2 * Math.floor(rnd() * mesh.vertices.length / 2) + 1] + 0.01 * (rnd() - 0.5));
      const t = i >= 20 && i < 26 ? 0.5 + 0.0002 * (i - 20) : 3 * rnd();
      events.push({ t, m: { type: 'strike', id: id++, drum, vertices: hit.vertices, weights: hit.weights, velocity: 0.5 + 0.5 * rnd() } });
    }
    events.push({ t: 1.2, m: { type: 'params', params: { maxVoices: 4 } } });
    events.push({ t: 1.7, m: { type: 'params', params: { dampA: 6, dampB: 3e-6 } } });
    events.sort((a, b) => a.t - b.t);

    const audio = new Float64Array(40);
    const vis = new Float64Array(40);
    const out = new Float64Array(128);
    let next = 0;
    let worstDt = 0;
    let worstRel = 0;
    let compared = 0;
    let steals = 0;
    let dropped = 0;
    const ids = new Set<number>();
    for (let frame = 0; frame < 3.5 * FS; frame += 128) {
      // Messages that arrived before this quantum are applied at its first frame; visual times use arrival time.
      while (next < events.length && events[next].t < frame / FS) {
        send(events[next].m, events[next].t);
        if (events[next].m.type === 'strike') ids.add((events[next].m as { id: number }).id);
        next++;
      }
      const started = engine.process(out, frame);
      for (const s of started?.strikes ?? []) {
        visual.started({ ...s });
        if (s.stole) steals++;
        dropped += s.dropped.length;
      }
      if ((frame / 128) % 5 !== 0) continue;
      const t = (frame + 128) / FS; // synth state now refers to the next sample to render
      for (const vid of ids) {
        const inAudio = engine.synth.voiceEnvelope(vid, audio);
        const inVisual = visual.envelope(vid, t, vis);
        if (!inAudio) {
          // Released by the synth (faded out, or below -120 dBFS): the visual must be silent too.
          if (inVisual) for (let n = 0; n < 40; n++) expect(vis[n]).toBeLessThan(1e-5);
          continue;
        }
        expect(inVisual).toBe(true);
        const tun = visual.tuning(vid)!;
        let top = 0;
        for (let n = 0; n < 40; n++) top = Math.max(top, audio[n]);
        for (let n = 0; n < 40; n++) {
          if (audio[n] < 1e-9 || vis[n] < 1e-9) {
            expect(Math.abs(vis[n] - audio[n])).toBeLessThan(1e-8);
            continue;
          }
          worstRel = Math.max(worstRel, Math.abs(vis[n] - audio[n]) / top);
          // Equivalent time offset of the visual envelope against the exponential decay.
          worstDt = Math.max(worstDt, Math.abs(Math.log(vis[n] / audio[n])) / tun.sigma[n]);
          compared++;
        }
      }
    }
    console.log(
      `60 strikes (${steals} steals, ${dropped} burst drops), damping change mid-ring; ${compared} (voice, mode, time) samples\n` +
        `worst envelope mismatch: ${(worstRel * 100).toExponential(2)}% of the voice's top mode, equivalent time offset ${(worstDt * 1000).toFixed(3)} ms (one frame = ${(FRAME * 1000).toFixed(1)} ms)`,
    );
    expect(steals).toBeGreaterThan(10);
    expect(compared).toBeGreaterThan(10000);
    expect(worstDt).toBeLessThan(FRAME);
  });

  it('time dilation: the fundamental shows at F_VIS, every visual frequency ratio equals the audio ratio, envelopes run in real time', () => {
    const visual = new VisualVoices(FS);
    const d = drums.square.data;
    visual.loadDrum('square', d);
    const loc = new PointLocator(drums.square.mesh).locate(0.31, 0.22)!;
    visual.prepare(1, 'square', loc.vertices, loc.weights, 1);
    visual.started({ id: 1, frame: 4800, stole: false, stolenId: null, dropped: [] });
    const f = modeFrequencies(d.lambdas);
    const env = new Float64Array(40);
    const c = new Float32Array(40);
    for (const t of [0.1, 0.37, 0.9]) {
      visual.coefficients('square', t, c);
      visual.envelope(1, t, env);
      for (let n = 0; n < 40; n++) {
        const tau = t - 0.1;
        expect(env[n]).toBeCloseTo(Math.abs(visual.amplitude(1, n)) * Math.exp(-visual.tuning(1)!.sigma[n] * tau), 12);
        const expected = visual.amplitude(1, n) * Math.exp(-visual.tuning(1)!.sigma[n] * tau) * Math.sin(2 * Math.PI * f[n] * (F_VIS / f[0]) * tau);
        expect(Math.abs(c[n] - expected)).toBeLessThan(1e-6 * Math.max(1, Math.abs(expected)));
      }
    }
    expect(F_VIS).toBeGreaterThanOrEqual(1.5);
    expect(F_VIS).toBeLessThanOrEqual(2);
    // Highest visual frequency stays far below the 30 Hz Nyquist rate of a 60 fps display.
    expect(F_VIS * (f[39] / f[0])).toBeLessThan(15);
  });

  it('per-drum envelopes (the spectrum strip) are the sum of the voice envelopes of that drum', () => {
    const visual = new VisualVoices(FS);
    for (const [id, d] of Object.entries(drums)) visual.loadDrum(id, d.data);
    const a = new PointLocator(drums.square.mesh).locate(0.31, 0.22)!;
    const b = new PointLocator(drums.square.mesh).locate(0.7, 0.4)!;
    const c = new PointLocator(drums.gwwA.mesh).locate(drums.gwwA.mesh.vertices[40], drums.gwwA.mesh.vertices[41])!;
    visual.prepare(1, 'square', a.vertices, a.weights, 1);
    visual.prepare(2, 'square', b.vertices, b.weights, 0.6);
    visual.prepare(3, 'gwwA', c.vertices, c.weights, 1);
    visual.started({ id: 1, frame: 4800, stole: false, stolenId: null, dropped: [] });
    visual.started({ id: 2, frame: 9600, stole: false, stolenId: null, dropped: [] });
    visual.started({ id: 3, frame: 9600, stole: false, stolenId: null, dropped: [] });
    const sum = new Float32Array(40);
    const e1 = new Float64Array(40), e2 = new Float64Array(40);
    for (const t of [0.15, 0.25, 0.8]) {
      visual.drumEnvelopes('square', t, sum);
      const has1 = visual.envelope(1, t, e1);
      const has2 = visual.envelope(2, t, e2);
      for (let n = 0; n < 40; n++) {
        const expected = (has1 ? e1[n] : 0) + (has2 ? e2[n] : 0);
        expect(Math.abs(sum[n] - expected)).toBeLessThan(1e-6 * Math.max(1e-6, expected));
      }
    }
  });
});
