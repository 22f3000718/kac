import { describe, expect, it } from 'vitest';
import { meshArea } from '../src/spectral/mesh';
import { gwwMesh } from '../src/spectral/meshgen/gww';
import { solveDrum } from '../src/spectral/solve';
import { pct } from './helpers';

const NEV = 40;

describe('Gordon-Webb-Wolpert isospectral pair', () => {
  it('both drums have area 3.5 (seven unit half-squares)', () => {
    expect(meshArea(gwwMesh('A', 4))).toBeCloseTo(3.5, 12);
    expect(meshArea(gwwMesh('B', 4))).toBeCloseTo(3.5, 12);
  });

  it('shared reference mesh: spectra match to 1e-8 (transplantation holds at the discrete level)', () => {
    const n = 32;
    const a = solveDrum(gwwMesh('A', n), { nev: NEV });
    const b = solveDrum(gwwMesh('B', n), { nev: NEV });
    expect(a.converged && b.converged).toBe(true);
    expect(a.nVertices).toBe(b.nVertices);
    let worst = 0;
    const rows: string[] = [];
    for (let k = 0; k < NEV; k++) {
      const gap = Math.abs(a.values[k] - b.values[k]) / a.values[k];
      worst = Math.max(worst, gap);
      if (k < 20) rows.push(`${String(k + 1).padStart(2)}  A ${a.values[k].toFixed(10).padStart(16)}  B ${b.values[k].toFixed(10).padStart(16)}  rel gap ${gap.toExponential(2)}`);
    }
    console.log(`GWW shared mesh, n = ${n} per leg, ${a.nVertices} vertices each\n${rows.join('\n')}\nworst rel gap over ${NEV} modes: ${worst.toExponential(3)}`);
    expect(worst).toBeLessThan(1e-8);
  });

  it('exact eigenvalues (m^2 + n^2) pi^2, m > n, of every half-square-tiled drum are present within 0.5%', () => {
    const n = 64;
    const targets = [
      [2, 1],
      [3, 1],
      [3, 2],
      [4, 1],
    ];
    for (const drum of ['A', 'B'] as const) {
      const spec = solveDrum(gwwMesh(drum, n), { nev: NEV });
      const rows: string[] = [];
      const errs: number[] = [];
      for (const [p, q] of targets) {
        const exact = (p * p + q * q) * Math.PI * Math.PI;
        let best = 0;
        for (let k = 1; k < NEV; k++) if (Math.abs(spec.values[k] - exact) < Math.abs(spec.values[best] - exact)) best = k;
        const e = (spec.values[best] - exact) / exact;
        errs.push(e);
        rows.push(`(${p},${q}) ${p * p + q * q}pi^2 = ${exact.toFixed(6)}  mode ${best + 1}  fem ${spec.values[best].toFixed(6)}  err ${pct(e)}`);
      }
      console.log(`GWW drum ${drum}, n = ${n}, ${spec.nVertices} vertices, exact eigenvalues\n${rows.join('\n')}`);
      for (const e of errs) expect(Math.abs(e)).toBeLessThan(0.005);
    }
  });

  it('independently meshed drums: gap is discretization error and shrinks under refinement', () => {
    const levels = [12, 24, 48];
    const gaps: number[] = [];
    const rows: string[] = [];
    for (const n of levels) {
      const a = solveDrum(gwwMesh('A', n, { jitter: 0.2, seed: 11 }), { nev: 20 });
      const b = solveDrum(gwwMesh('B', n, { jitter: 0.2, seed: 29 }), { nev: 20 });
      expect(a.converged && b.converged).toBe(true);
      let worst = 0;
      let mean = 0;
      for (let k = 0; k < 20; k++) {
        const g = Math.abs(a.values[k] - b.values[k]) / a.values[k];
        worst = Math.max(worst, g);
        mean += g / 20;
      }
      gaps.push(worst);
      rows.push(`n = ${String(n).padStart(2)} (${a.nVertices} / ${b.nVertices} vertices)  max rel gap modes 1-20 ${pct(worst)}  mean ${pct(mean)}`);
    }
    console.log(`GWW independently jittered meshes\n${rows.join('\n')}\nreduction factors: ${gaps.slice(1).map((g, i) => (gaps[i] / g).toFixed(2)).join(', ')}`);
    expect(gaps[1]).toBeLessThan(gaps[0]);
    expect(gaps[2]).toBeLessThan(gaps[1]);
    expect(gaps[2]).toBeLessThan(0.01);
  });

  it('reports lowest eigenvalues at leg 2 next to Driscoll (1997) for comparison', () => {
    // Driscoll, "Eigenmodes of isospectral drums", SIAM Review 39 (1997), values as recalled; informational only.
    const driscoll = [2.5379439998, 3.65550971352, 5.17555935622, 6.53755744376, 7.24807786256, 9.2092949984, 10.5969856913, 11.5413953956, 12.3370055014, 13.0536540557];
    const spec = solveDrum(gwwMesh('A', 64, { leg: 2 }), { nev: 10 });
    const rows = driscoll.map((d, k) => `${String(k + 1).padStart(2)}  fem ${spec.values[k].toFixed(6).padStart(10)}  Driscoll ${d.toFixed(6).padStart(10)}  diff ${pct((spec.values[k] - d) / d)}`);
    console.log(`GWW drum A, leg 2, n = 64, ${spec.nVertices} vertices\n${rows.join('\n')}`);
  });
});
