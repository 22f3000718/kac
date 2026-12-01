import { describe, expect, it } from 'vitest';
import { F1_MAX, F1_MIN, modeFrequency, pitchScale } from '../src/audio/dsp/modal';
import { PRESET_DRUMS } from '../src/drums/presets';
import { solveDrum } from '../src/spectral/solve';

describe('pitch range is enforced by size, never by rescaling', () => {
  it('every preset drum the UI offers has pitchScale exactly 1', () => {
    const rows: string[] = [];
    for (const p of PRESET_DRUMS) {
      const s = solveDrum(p.mesh(), { nev: 3 });
      const f1 = modeFrequency(s.values[0]);
      rows.push(`${p.id.padEnd(8)} f_1 ${f1.toFixed(2)} Hz`);
      expect(f1).toBeGreaterThanOrEqual(F1_MIN);
      expect(f1).toBeLessThanOrEqual(F1_MAX);
      expect(pitchScale(s.values[0])).toBe(1);
    }
    console.log(rows.join('\n'));
  });
});
