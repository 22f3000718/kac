import { describe, expect, it } from 'vitest';
import { drumSpectrum } from '../src/investigator/spectrum';
import { perimeter, signedArea } from '../src/geom/polygon';
import { erf, heatTraceFit, weylEstimates } from '../src/inverse/heatTrace';
import { ellipse } from '../src/inverse/shapeError';
import { SmoothShape } from '../src/inverse/smoothShape';
import { hiddenDrumParams } from '../src/mystery/request';
import { gwwPolygon } from '../src/spectral/meshgen/gww';
import { mulberry32 } from '../src/spectral/rng';

const rect = (a: number, b: number) => Float64Array.from([0, 0, a, 0, a, b, 0, b]);
function rectExact(a: number, b: number, n: number): Float64Array {
  const v: number[] = [];
  for (let m = 1; m < 60; m++) for (let k = 1; k < 60; k++) v.push(Math.PI ** 2 * ((m * m) / (a * a) + (k * k) / (b * b)));
  return Float64Array.from(v.sort((x, y) => x - y).slice(0, n));
}
const lShape = Float64Array.from([0, 0, 1.6, 0, 1.6, 0.8, 0.8, 0.8, 0.8, 1.6, 0, 1.6]);

interface Known {
  name: string;
  outline: Float64Array;
  corners: 'clip' | 'ear';
  exact?: Float64Array; // analytic eigenvalues when known
}

// Calibration shapes (the uncertainty floors were set from these) and validation shapes never used for that.
const calibration: Known[] = [
  { name: 'disk r 0.8', outline: ellipse(0.8, 0.8, 0), corners: 'clip' },
  { name: 'ellipse 1.5', outline: ellipse(0.8 * Math.sqrt(1.5), 0.8 / Math.sqrt(1.5), 0), corners: 'clip' },
  { name: 'ellipse 2', outline: ellipse(0.8 * Math.SQRT2, 0.8 / Math.SQRT2, 0), corners: 'clip' },
  { name: 'square 1.4', outline: rect(1.4, 1.4), corners: 'ear', exact: rectExact(1.4, 1.4, 40) },
  { name: 'rectangle 2 x 1', outline: rect(2, 1), corners: 'ear', exact: rectExact(2, 1, 40) },
  { name: 'GWW A', outline: gwwPolygon('A'), corners: 'ear' },
  { name: 'GWW B', outline: gwwPolygon('B'), corners: 'ear' },
  ...[1, 2, 3, 4, 5, 6].map((g) => ({ name: `mystery #${g}`, outline: SmoothShape.create(3, hiddenDrumParams(g)).outline(256), corners: 'clip' as const })),
];
const validation: Known[] = [
  ...[7, 8, 9, 10, 11, 12, 13, 14].map((g) => ({ name: `mystery #${g}`, outline: SmoothShape.create(3, hiddenDrumParams(g)).outline(256), corners: 'clip' as const })),
  ...[1, 2, 3, 4].map((s) => {
    const rnd = mulberry32(500 + s);
    const params = [Math.log(0.8)];
    for (let k = 1; k <= 4; k++) params.push(((2 * rnd() - 1) * 0.25) / k, ((2 * rnd() - 1) * 0.25) / k);
    return { name: `smooth K4 #${s}`, outline: SmoothShape.create(4, params).outline(256), corners: 'clip' as const };
  }),
  { name: 'ellipse 1.3', outline: ellipse(0.9 * Math.sqrt(1.3), 0.9 / Math.sqrt(1.3), 0.4), corners: 'clip' },
  { name: 'ellipse 1.8', outline: ellipse(0.7 * Math.sqrt(1.8), 0.7 / Math.sqrt(1.8), 1.1), corners: 'clip' },
  { name: 'rectangle 1.5 x 1', outline: rect(1.5, 1), corners: 'ear', exact: rectExact(1.5, 1, 40) },
  { name: 'L-shape', outline: lShape, corners: 'ear' },
];

function check(set: Known[]): { rows: string[]; worst: { area: number; perimeter: number; iso: number }; covered: number; total: number } {
  const rows: string[] = [];
  const worst = { area: 0, perimeter: 0, iso: 0 };
  let covered = 0;
  let total = 0;
  for (const s of set) {
    const A = Math.abs(signedArea(s.outline));
    const L = perimeter(s.outline);
    const Q = (L * L) / (4 * Math.PI * A);
    const specs: [string, Float64Array][] = [['P1 FEM', drumSpectrum(s.outline, s.corners)]];
    if (s.exact) specs.push(['exact', s.exact]);
    for (const [kind, l] of specs) {
      const w = weylEstimates(l, kind === 'exact' ? null : undefined);
      const ea = w.area.value / A - 1;
      const el = w.perimeter.value / L - 1;
      const eq = w.isoperimetric.value / Q - 1;
      worst.area = Math.max(worst.area, Math.abs(ea));
      worst.perimeter = Math.max(worst.perimeter, Math.abs(el));
      worst.iso = Math.max(worst.iso, Math.abs(eq));
      for (const [est, truth] of [
        [w.area, A],
        [w.perimeter, L],
        [w.isoperimetric, Q],
      ] as const) {
        total++;
        if (Math.abs(est.value - truth) <= est.uncertainty) covered++;
      }
      const pct = (x: number) => `${x >= 0 ? '+' : ''}${(100 * x).toFixed(2)}%`;
      const rel = (e: { value: number; uncertainty: number }) => `${((100 * e.uncertainty) / e.value).toFixed(1)}%`;
      rows.push(`${s.name.padEnd(18)} ${kind.padEnd(6)} area ${pct(ea).padStart(7)} (+-${rel(w.area)})  perimeter ${pct(el).padStart(7)} (+-${rel(w.perimeter)})  L^2/4piA ${pct(eq).padStart(7)} (+-${rel(w.isoperimetric)})`);
    }
  }
  return { rows, worst, covered, total };
}

describe('heat-trace estimates of area and perimeter from 40 eigenvalues', () => {
  it('erf to 1e-14 against reference values', () => {
    const ref: [number, number][] = [
      [0.1, 0.1124629160182849],
      [0.5, 0.5204998778130465],
      [1, 0.8427007929497149],
      [2, 0.9953222650189527],
      [2.6, 0.9997639655834707],
      [3, 0.9999779095030014],
      [4.5, 0.9999999998033839],
    ];
    for (const [x, v] of ref) expect(Math.abs(erf(x) - v)).toBeLessThan(1e-14);
  });

  it('a pure Weyl spectrum (three-term heat trace) is fitted exactly', () => {
    // Counting function N(lambda) = A lambda/(4 pi) - L sqrt(lambda)/(4 pi) + C, inverted at n - 1/2: the fit model
    // for that staircase is exact up to the staircase's own discreteness, so A and L come back to a few 1e-3.
    const A = 2, L = 5.5, C = 1 / 6;
    const lam = Array.from({ length: 40 }, (_, i) => {
      const n = i + 1 - 0.5 - C;
      const s = (L / (4 * Math.PI) + Math.sqrt((L / (4 * Math.PI)) ** 2 + (4 * A * n) / (4 * Math.PI))) / ((2 * A) / (4 * Math.PI));
      return s * s;
    });
    const f = heatTraceFit(lam, { alpha: 1, beta: 10, constant: null });
    expect(Math.abs(f.area / A - 1)).toBeLessThan(5e-3);
    expect(Math.abs(f.perimeter / L - 1)).toBeLessThan(2e-2);
  });

  it('measured accuracy: every estimate within its stated uncertainty, on calibration and on validation shapes', () => {
    for (const [name, set] of [
      ['calibration', calibration],
      ['validation', validation],
    ] as const) {
      const r = check(set);
      console.log(`${name}: worst error area ${(100 * r.worst.area).toFixed(2)}%, perimeter ${(100 * r.worst.perimeter).toFixed(2)}%, L^2/(4 pi A) ${(100 * r.worst.iso).toFixed(2)}%; ${r.covered}/${r.total} within the stated uncertainty\n${r.rows.join('\n')}`);
      expect(r.covered).toBe(r.total);
    }
  });
});
