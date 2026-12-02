import { describe, expect, it } from 'vitest';
import { shapeError } from '../../src/inverse/shapeError';
import { SmoothShape } from '../../src/inverse/smoothShape';
import { investigateSpectrum, VERDICT_TEXT } from '../../src/investigator/investigate';
import { nodeEnv, referenceSpectrum } from '../../src/investigator/spectrum';
import { hiddenDrumParams } from '../../src/mystery/request';

// Held-out check: ten mystery drums with fresh seeds (games 1001 to 1010), never used to tune anything. First run on
// 2026-12-02, recorded as-is in docs/RESULTS.md (M6, held-out). It records; it does not gate on the verdicts.
describe('spectral investigator: held-out mystery drums', () => {
  it('games 1001 to 1010', async () => {
    const rows: string[] = [];
    for (let g = 1001; g <= 1010; g++) {
      const outline = SmoothShape.create(3, hiddenDrumParams(g)).outline(256);
      const r = await investigateSpectrum(referenceSpectrum(outline, 'clip'), nodeEnv, { seed: g });
      const best = r.runs.find((s) => s.fits) ?? [...r.runs].sort((a, b) => a.residual20 - b.residual20)[0];
      const err = shapeError(outline, best.outline).error;
      const d = r.pairs.map((p) => `${p.a}/${p.b} ${(100 * p.shapeDistance).toFixed(1)}%`).join(' ');
      rows.push(`#${g}: ${r.runs.map((s) => `${s.id} ${s.residual20.toExponential(2)}${s.fits ? '' : ' (no fit)'}`).join(', ')}; ${d || 'no pairs'}; ${VERDICT_TEXT[r.verdict]}; ${best.id} vs the hidden outline ${(100 * err).toFixed(2)}%`);
    }
    console.log(rows.join('\n'));
    expect(rows.length).toBe(10);
  });
});
