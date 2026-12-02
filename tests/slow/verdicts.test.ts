import { describe, expect, it } from 'vitest';
import { SmoothShape } from '../../src/inverse/smoothShape';
import { investigateSpectrum, VERDICT_TEXT } from '../../src/investigator/investigate';
import { nodeEnv, referenceSpectrum } from '../../src/investigator/spectrum';
import { hiddenDrumParams } from '../../src/mystery/request';

// The ten mystery drums of the page (games 1 to 10), each investigated from its spectrum alone.
describe('spectral investigator: the ten mystery drums', () => {
  it('every one gives "One drum fits"', async () => {
    const rows: string[] = [];
    const verdicts: string[] = [];
    const all: number[] = [];
    for (let g = 1; g <= 10; g++) {
      const target = referenceSpectrum(SmoothShape.create(3, hiddenDrumParams(g)).outline(256), 'clip');
      const r = await investigateSpectrum(target, nodeEnv, { seed: g });
      verdicts.push(r.verdict);
      all.push(...r.runs.map((s) => s.residual20));
      const d = r.pairs.map((p) => `${p.a}/${p.b} ${(100 * p.shapeDistance).toFixed(1)}%`).join(' ');
      rows.push(`#${g}: ${r.runs.map((s) => `${s.id} ${s.residual20.toExponential(2)}${s.fits ? '' : ' (no fit)'} ${(s.ms / 1000).toFixed(1)} s`).join(', ')}; ${d || 'no pairs'} -> ${VERDICT_TEXT[r.verdict]}`);
    }
    console.log(`${rows.join('\n')}\nsearches fitting: ${all.filter((x) => x < 1e-3).length}/${all.length}`);
    expect(verdicts).toEqual(Array(10).fill('one'));
  });
});
