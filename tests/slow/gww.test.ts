import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { meshToTarget } from '../../src/mesh/mesher';
import { buildResiduals, makeTarget } from '../../src/inverse/residuals';
import { PolygonShape } from '../../src/inverse/polygonShape';
import type { Progress } from '../../src/inverse/search';
import { shapeError } from '../../src/inverse/shapeError';
import { gwwMesh, gwwPolygon } from '../../src/spectral/meshgen/gww';
import { mulberry32 } from '../../src/spectral/rng';
import { solveDrum } from '../../src/spectral/solve';
import { gwwSearch, gwwTargets, jitterPolygon, searchFrom } from '../inverseTrials';

const A = gwwPolygon('A');
const B = gwwPolygon('B');

describe('M5 GWW: polygon search for the spectrum of drum B', () => {
  it('from jittered A it lands on A, from jittered B on B (structured meshes, exact discrete isospectrality); recorded for replay', () => {
    const targets = gwwTargets();
    const replay: Record<string, unknown> = { target: Array.from(targets.fine.slice(0, 20)), A: Array.from(A), B: Array.from(B), runs: [] as unknown[] };
    const rows: string[] = [];
    for (const [from, seed] of [['A', 4], ['B', 5]] as const) {
      const start = jitterPolygon(from === 'A' ? A : B, mulberry32(seed));
      const frames: { phase: string; iter: number; rms: number; polygon: number[] }[] = [];
      const r = gwwSearch(from, start, targets, (p: Progress) => frames.push({ phase: p.phase, iter: p.iter, rms: p.rms, polygon: Array.from(p.outline, (x) => +x.toFixed(6)) }));
      const eA = shapeError(A, r.outline).error;
      const eB = shapeError(B, r.outline).error;
      const e0 = shapeError(from === 'A' ? A : B, Float64Array.from(start)).error;
      rows.push(`from jittered ${from} (start ${(100 * e0).toFixed(2)}% off): rms ${r.rms.toExponential(2)}, shape error vs A ${(100 * eA).toFixed(4)}%, vs B ${(100 * eB).toFixed(4)}%, ${r.iterations} iterations, ${r.solves} solves, ${r.ms.toFixed(0)} ms`);
      (replay.runs as unknown[]).push({ from, start, frames, final: Array.from(r.outline), lambdas: Array.from(r.lambdas), rms: r.rms, shapeErrorA: eA, shapeErrorB: eB });
      expect(r.rms).toBeLessThan(1e-8);
      expect(from === 'A' ? eA : eB).toBeLessThan(1e-3);
      expect(from === 'A' ? eB : eA).toBeGreaterThan(0.1);
    }
    writeFileSync('public/replays/gww.json', JSON.stringify(replay));
    console.log(rows.join('\n'));
  });

  it('on independent unstructured meshes (the real mesher) from jittered A: residual at discretization level, shape error shrinking with resolution', () => {
    // Target from a fine structured mesh of B (n = 48). The search meshes its polygon with the mesher (defect
    // correction in the coarse phase), at two polish resolutions.
    const t = solveDrum(gwwMesh('B', 48), { nev: 24 }).values;
    const rows: string[] = [];
    const errs: number[] = [];
    for (const fine of [{ target: 2600, max: 3000 }, { target: 10000, max: 11000 }]) {
      const r = searchFrom({ target: t, nModes: 20, fine }, { kind: 'polygon', polygon: jitterPolygon(A, mulberry32(4)), sharpCorners: 'ear' });
      // Discretization level: the exact A on a mesher mesh of the same size, against the same target.
      const ref = PolygonShape.create(A, 'ear');
      const m = meshToTarget(A, { ...fine, seed: 3, sharpCorners: 'ear' });
      if (!m.ok) throw new Error(m.detail);
      ref.adopt(m.mesh, m.boundary);
      const disc = buildResiduals(ref, solveDrum(ref.mesh, { nev: 24 }), makeTarget(t, 20), false).rms;
      const eA = shapeError(A, r.outline).error;
      const eB = shapeError(B, r.outline).error;
      errs.push(eA);
      rows.push(`unstructured, ~${fine.target} vertices: rms ${r.rms.toExponential(2)} (exact A on a mesh of the same size: ${disc.toExponential(2)}), shape error vs A ${(100 * eA).toFixed(2)}%, vs B ${(100 * eB).toFixed(1)}%, ${(r.ms / 1000).toFixed(1)} s`);
      expect(r.rms).toBeLessThan(disc);
      expect(eB).toBeGreaterThan(10 * eA);
    }
    console.log(rows.join('\n'));
    expect(errs[1]).toBeLessThan(errs[0]);
  });
});
