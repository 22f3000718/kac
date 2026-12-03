import { describe, expect, it } from 'vitest';
import { makeDrumData, type DrumData } from '../src/audio/dsp/modal';
import { DrumEngine } from '../src/audio/dsp/engine';
import type { ToWorklet } from '../src/audio/messages';
import { alignSigns } from '../src/draw/align';
import { vertexGradients } from '../src/render/vertexGradients';
import { meshShape } from '../src/draw/drum';
import { strokeToShape } from '../src/draw/stroke';
import { PointLocator } from '../src/geom/locator';
import type { Mesh } from '../src/spectral/mesh';
import { mulberry32 } from '../src/spectral/rng';
import { solveDrum } from '../src/spectral/solve';
import { VisualVoices } from '../src/visual/voices';
import { blob } from './strokes';

const FS = 48000;

function drawnDrum(): { coarse: { mesh: Mesh; data: DrumData }; fine: { mesh: Mesh; data: DrumData } } {
  const s = strokeToShape(blob(mulberry32(21), 500, 400, 160, { wobble: 0.35 }));
  if (!s.ok) throw new Error(s.detail);
  const level = (l: 'coarse' | 'fine') => {
    const m = meshShape(s, l);
    if (!m.ok) throw new Error(m.detail);
    const sp = solveDrum(m.mesh, { nev: 16 });
    return { mesh: m.mesh, data: makeDrumData(sp.values, sp.modes, sp.nVertices) };
  };
  return { coarse: level('coarse'), fine: level('fine') };
}

describe('progressive solve: coarse drum, then the fine one swapped in', () => {
  const d = drawnDrum();
  const msg = (id: string, x: DrumData): ToWorklet => ({ type: 'drum', id, lambdas: x.lambdas, rows: x.rows, nModes: x.nModes, nVertices: x.nVertices });
  const strike = (id: number, drum: string, mesh: Mesh): ToWorklet => {
    const t = mesh.triangles;
    return { type: 'strike', id, drum, vertices: [t[30], t[31], t[32]], weights: [0.2, 0.3, 0.5], velocity: 0.9 };
  };

  it('the swap only affects new strikes: a voice ringing on the coarse modes keeps them', () => {
    const quanta = 600;
    const run = (script: (q: number, e: DrumEngine) => void) => {
      const e = new DrumEngine(FS);
      const out = new Float64Array(quanta * 128);
      for (let q = 0; q < quanta; q++) {
        script(q, e);
        e.process(out.subarray(q * 128, (q + 1) * 128), q * 128);
      }
      return out;
    };
    // Swapped: one drum id; the fine data replaces the coarse at quantum 100, the second strike follows it.
    const swapped = run((q, e) => {
      if (q === 0) {
        e.post(msg('drawn', d.coarse.data));
        e.post(strike(1, 'drawn', d.coarse.mesh));
      }
      if (q === 100) {
        e.post(msg('drawn', d.fine.data));
        e.post(strike(2, 'drawn', d.fine.mesh));
      }
    });
    // Reference: two separate drums, struck at the same times.
    const separate = run((q, e) => {
      if (q === 0) {
        e.post(msg('c', d.coarse.data));
        e.post(msg('f', d.fine.data));
        e.post(strike(1, 'c', d.coarse.mesh));
      }
      if (q === 100) e.post(strike(2, 'f', d.fine.mesh));
    });
    // Without the swap, the first voice alone: the swapped run must equal it until the second strike.
    const coarseOnly = run((q, e) => {
      if (q === 0) {
        e.post(msg('drawn', d.coarse.data));
        e.post(strike(1, 'drawn', d.coarse.mesh));
      }
    });
    let diffSep = 0;
    let diffBefore = 0;
    let peak = 0;
    for (let i = 0; i < swapped.length; i++) {
      diffSep = Math.max(diffSep, Math.abs(swapped[i] - separate[i]));
      if (i < 100 * 128) diffBefore = Math.max(diffBefore, Math.abs(swapped[i] - coarseOnly[i]));
      peak = Math.max(peak, Math.abs(swapped[i]));
    }
    console.log(`swap at 267 ms: coarse ${d.coarse.data.nVertices} -> fine ${d.fine.data.nVertices} vertices; max |swapped - two separate drums| = ${diffSep} (peak ${peak.toFixed(3)})`);
    expect(diffSep).toBe(0);
    expect(diffBefore).toBe(0);
  });

  it('unloading a drum leaves its ringing voices alone and ignores late strikes on it', () => {
    const e = new DrumEngine(FS);
    const ref = new DrumEngine(FS);
    for (const x of [e, ref]) {
      x.post(msg('old', d.coarse.data));
      x.post(strike(1, 'old', d.coarse.mesh));
    }
    e.post({ type: 'unload', id: 'old' });
    e.post(strike(2, 'old', d.coarse.mesh)); // arrives after the unload: dropped
    const a = new Float64Array(128);
    const b = new Float64Array(128);
    let diff = 0;
    for (let q = 0; q < 200; q++) {
      e.process(a, q * 128);
      ref.process(b, q * 128);
      for (let i = 0; i < 128; i++) diff = Math.max(diff, Math.abs(a[i] - b[i]));
    }
    expect(diff).toBe(0);
  });

  it('visual voices of an unloaded drum are pruned once they decay', () => {
    const vv = new VisualVoices(FS);
    vv.loadDrum('old', d.coarse.data);
    const t = d.coarse.mesh.triangles;
    for (let id = 1; id <= 5; id++) {
      vv.prepare(id, 'old', [t[3 * id], t[3 * id + 1], t[3 * id + 2]], [0.3, 0.3, 0.4], 1);
      vv.started({ id, frame: id * 480, stole: false, stolenId: null, dropped: [] });
    }
    vv.unloadDrum('old');
    vv.prune(0.5);
    expect(vv.voiceCount).toBe(5);
    vv.prune(30);
    expect(vv.voiceCount).toBe(0);
  });

  it('fine eigenvectors are sign-aligned with the coarse ones before the swap', () => {
    const fine = { ...d.fine.data, rows: d.fine.data.rows.slice() };
    const N = fine.nModes;
    // Flip a few modes on purpose, then align.
    for (const n of [0, 3, 7]) for (let v = 0; v < fine.nVertices; v++) fine.rows[v * N + n] *= -1;
    const loc = new PointLocator(d.coarse.mesh);
    alignSigns(fine, d.fine.mesh, d.coarse.data, loc);
    // Overlap with the coarse modes is now positive and close to 1 for every mode (int phi^2 = 1 on both meshes,
    // approximated by the fine mesh's lumped vertex areas).
    const v = d.fine.mesh.vertices;
    const t = d.fine.mesh.triangles;
    const w = new Float64Array(fine.nVertices);
    for (let e = 0; e < t.length; e += 3) {
      const [a, b, c] = [t[e], t[e + 1], t[e + 2]];
      const area = Math.abs((v[2 * b] - v[2 * a]) * (v[2 * c + 1] - v[2 * a + 1]) - (v[2 * c] - v[2 * a]) * (v[2 * b + 1] - v[2 * a + 1])) / 6;
      w[a] += area;
      w[b] += area;
      w[c] += area;
    }
    const overlaps: number[] = [];
    for (let n = 0; n < N; n++) {
      let s = 0;
      for (let i = 0; i < fine.nVertices; i++) {
        const hit = loc.locate(v[2 * i], v[2 * i + 1]);
        if (!hit) continue;
        let cv = 0;
        for (let k = 0; k < 3; k++) cv += hit.weights[k] * d.coarse.data.rows[hit.vertices[k] * N + n];
        s += w[i] * cv * fine.rows[i * N + n];
      }
      overlaps.push(s);
    }
    console.log(`overlap of aligned fine modes with coarse modes: min ${Math.min(...overlaps).toFixed(4)}, max ${Math.max(...overlaps).toFixed(4)}`);
    for (const s of overlaps) expect(s).toBeGreaterThan(0.9);
  });

  it('sign alignment flips the precomputed shading gradients with their modes', () => {
    const rows = d.fine.data.rows.slice();
    const N = d.fine.data.nModes;
    for (const n of [0, 3, 7]) for (let v = 0; v < d.fine.data.nVertices; v++) rows[v * N + n] *= -1;
    const g = vertexGradients(d.fine.mesh, rows, N);
    const fine = { ...d.fine.data, rows, grads: { gx: g.gx, gy: g.gy } };
    alignSigns(fine, d.fine.mesh, d.coarse.data, new PointLocator(d.coarse.mesh));
    const expected = vertexGradients(d.fine.mesh, fine.rows, N);
    expect(Array.from(fine.grads.gx)).toEqual(Array.from(expected.gx));
    expect(Array.from(fine.grads.gy)).toEqual(Array.from(expected.gy));
  });
});
