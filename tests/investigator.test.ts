import { describe, expect, it } from 'vitest';
import { perimeter, signedArea } from '../src/geom/polygon';
import { SmoothShape } from '../src/inverse/smoothShape';
import { checkCandidates, conclude, decoyRectangle, investigateSpectrum, lineup, VERDICT_TEXT, type Fitted } from '../src/investigator/investigate';
import { nodeEnv, referenceSpectrum } from '../src/investigator/spectrum';
import { hiddenDrumParams } from '../src/mystery/request';
import { gwwPolygon } from '../src/spectral/meshgen/gww';
import { mulberry32 } from '../src/spectral/rng';

const A = gwwPolygon('A');
const B = gwwPolygon('B');
const fmt = (x: number) => x.toExponential(2);
// The first seeds whose shuffle puts the given list in its own order and reversed, so both orders are tested.
const bothOrders = (n: number[]) => [n.find((s) => lineup([A, B], mulberry32(s)).source[0] === 0)!, n.find((s) => lineup([A, B], mulberry32(s)).source[0] === 1)!];
const SEEDS = bothOrders([1, 2, 3, 4, 5, 6, 7, 8]);

describe('spectral investigator: verdict logic', () => {
  const disk = (id: string, r: number, residual20: number): Fitted => {
    const o = Float64Array.from({ length: 128 }, (_, i) => r * (i % 2 ? Math.sin((Math.PI * (i - 1)) / 64) : Math.cos((Math.PI * i) / 64)));
    return { id, outline: o, lambdas: new Float64Array(20).fill(1), residual20, fits: residual20 < 1e-3, area: 0, perimeter: 0 };
  };
  it('none, one (outlines within 10%), several (two fitting outlines more than 10% apart)', () => {
    expect(conclude([disk('a', 1, 2e-3), disk('b', 1, 5e-2)]).verdict).toBe('none');
    expect(conclude([disk('a', 1, 2e-4), disk('b', 1.02, 3e-4), disk('c', 1.5, 3e-2)]).verdict).toBe('one');
    const c = conclude([disk('a', 1, 2e-4), disk('b', 1.2, 3e-4)]);
    expect(c.verdict).toBe('several');
    expect(c.groups).toEqual([['a'], ['b']]);
    expect(VERDICT_TEXT[c.verdict]).toBe('Several distinct drums fit');
  });

  it('candidates get neutral labels in a random order; the decoy has the area and perimeter of drum A', () => {
    const orders = new Set<string>();
    for (let s = 1; s <= 8; s++) {
      const l = lineup([A, B], mulberry32(s));
      expect(l.candidates.map((c) => c.label)).toEqual(['candidate 1', 'candidate 2']);
      orders.add(l.source.join(','));
    }
    expect(orders).toEqual(new Set(['0,1', '1,0']));
    const d = decoyRectangle(A);
    expect(Math.abs(signedArea(d)) / Math.abs(signedArea(A)) - 1).toBeLessThan(1e-12);
    expect(perimeter(d) / perimeter(A) - 1).toBeLessThan(1e-12);
  });
});

describe('spectral investigator: verdicts on known cases', () => {
  it('GWW: the spectrum of drum B, candidates A and B in either order: both fit, "Several distinct drums fit"', async () => {
    const target = referenceSpectrum(B, 'ear');
    for (const seed of SEEDS) {
      const { candidates, source } = lineup([A, B], mulberry32(seed));
      const r = await checkCandidates(target, candidates, nodeEnv);
      console.log(`GWW, order ${source.map((k) => 'AB'[k]).join('')}: ${r.candidates.map((c) => `${c.id} residual_20 ${fmt(c.residual20)}`).join(', ')}; shape distance ${(100 * r.pairs[0].shapeDistance).toFixed(1)}%, spectral distance ${fmt(r.pairs[0].spectralDistance)} -> ${VERDICT_TEXT[r.verdict]}`);
      expect(r.verdict).toBe('several');
      expect(r.candidates.every((c) => c.fits)).toBe(true);
    }
  });

  it('decoy: the spectrum of drum A, candidates A and a rectangle with the same area and perimeter: only A fits, "One drum fits"', async () => {
    const target = referenceSpectrum(A, 'ear');
    for (const seed of SEEDS) {
      const { candidates, source } = lineup([A, decoyRectangle(A)], mulberry32(seed));
      const r = await checkCandidates(target, candidates, nodeEnv);
      console.log(`decoy, order ${source.map((k) => (k ? 'decoy' : 'A')).join(', ')}: ${r.candidates.map((c) => `${c.id} residual_20 ${fmt(c.residual20)}`).join(', ')} -> ${VERDICT_TEXT[r.verdict]}`);
      expect(r.verdict).toBe('one');
      expect(r.candidates.map((c) => c.fits)).toEqual(source.map((k) => k === 0));
    }
  });

  it('no candidate tell: across 5 reference-mesh seeds the two GWW candidates score within 10x of each other, which one is lower varies, and the decoy stays far off', async () => {
    const rows: string[] = [];
    const lowerIsB: boolean[] = [];
    for (const seed of [2, 3, 4, 5, 6]) {
      const g = await checkCandidates(referenceSpectrum(B, 'ear', seed), [{ label: 'A', outline: A }, { label: 'B', outline: B }], nodeEnv);
      const d = await checkCandidates(referenceSpectrum(A, 'ear', seed), [{ label: 'A', outline: A }, { label: 'decoy', outline: decoyRectangle(A) }], nodeEnv);
      const [ra, rb] = g.candidates.map((c) => c.residual20);
      const [da, dd] = d.candidates.map((c) => c.residual20);
      rows.push(`seed ${seed}: GWW A ${fmt(ra)}, B (hidden) ${fmt(rb)}; decoy case A ${fmt(da)}, decoy ${fmt(dd)}`);
      expect(Math.min(ra, rb)).toBeGreaterThan(0);
      expect(Math.max(ra, rb) / Math.min(ra, rb)).toBeLessThan(10);
      expect(g.verdict).toBe('several');
      expect(dd / da).toBeGreaterThan(100);
      expect(d.verdict).toBe('one');
      lowerIsB.push(rb < ra);
    }
    console.log(rows.join('\n'));
    expect(new Set(lowerIsB).size).toBe(2);
  });

  it('mystery drum #1 from its spectrum alone: three searches, "One drum fits"', async () => {
    const target = referenceSpectrum(SmoothShape.create(3, hiddenDrumParams(1)).outline(256), 'clip');
    const r = await investigateSpectrum(target, nodeEnv, { seed: 1 });
    console.log(`mystery #1: ${r.runs.map((s) => `${s.id} residual_20 ${fmt(s.residual20)} (${(s.ms / 1000).toFixed(1)} s)`).join(', ')}; groups ${JSON.stringify(r.groups)} -> ${VERDICT_TEXT[r.verdict]}`);
    expect(r.verdict).toBe('one');
  });
});
