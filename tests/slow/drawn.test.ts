import { it } from 'vitest';

// The story's Chapter 2 hides the visitor's own drawing and says "Usually, yes" when the search finds it. This records
// how the investigation does on drawn-like blobs (strokes through the real stroke pipeline), as measured, without a
// gate: docs/RESULTS.md has the numbers.
import { investigateSpectrum } from '../../src/investigator/investigate';
import { nodeEnv, referenceSpectrum } from '../../src/investigator/spectrum';
import { shapeError } from '../../src/inverse/shapeError';
import { strokeToShape } from '../../src/draw/stroke';
import { mulberry32 } from '../../src/spectral/rng';

it('drawn blobs', async () => {
  const rnd = mulberry32(5);
  const rows: string[] = [];
  for (let k = 0; k < 6; k++) {
    const a = [0.06 + 0.1 * rnd(), 0.04 + 0.08 * rnd(), 0.02 + 0.05 * rnd()];
    const ph = [6 * rnd(), 6 * rnd(), 6 * rnd()];
    const asp = 0.7 + 0.3 * rnd();
    const R = 140 + 60 * rnd();
    const stroke: number[] = [];
    for (let i = 0; i <= 120; i++) {
      const t = (2 * Math.PI * i) / 120;
      const w = 1 + a[0] * Math.sin(2 * t + ph[0]) + a[1] * Math.sin(3 * t + ph[1]) + a[2] * Math.sin(5 * t + ph[2]);
      stroke.push(500 + R * w * Math.cos(t), 400 + asp * R * w * Math.sin(t));
    }
    const s = strokeToShape(stroke);
    if (!s.ok) { rows.push(`${k}: rejected ${s.reason}`); continue; }
    const o = s.polygon;
    let mx = 0, my = 0; const n = o.length / 2;
    for (let i = 0; i < o.length; i += 2) { mx += o[i] / n; my += o[i + 1] / n; }
    const c = Float64Array.from(o, (v, i) => v - (i % 2 ? my : mx));
    const t0 = performance.now();
    const r = await investigateSpectrum(referenceSpectrum(c, 'clip'), nodeEnv, { seed: 100000 + k });
    const best = r.runs.find((x) => x.fits) ?? [...r.runs].sort((p, q) => p.residual20 - q.residual20)[0];
    rows.push(`${k}: amp ${a.map((x) => x.toFixed(2))} aspect ${asp.toFixed(2)}: ${r.verdict}, fits ${r.runs.map((x) => x.fits)}, best residual ${best.residual20.toExponential(1)}, shape error ${(100 * shapeError(best.outline, c).error).toFixed(1)}% (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
  }
  console.log(rows.join('\n'));
}, 3_600_000);
