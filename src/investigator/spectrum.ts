import { meshShape } from '../draw/drum';
import { multiStart } from '../inverse/search';
import { solveDrum } from '../spectral/solve';
import type { InvestigatorEnv } from './investigate';
import { REFERENCE_SEED, SCORING_SEED } from './reference';

// The investigator's computations without workers, for tests: the same code the page's workers run (the drawing
// worker's fine mesh with seed 1, Lanczos tol 1e-8, 40 modes; the inverse worker's search).

export function drumSpectrum(outline: Float64Array, sharpCorners: 'clip' | 'ear', seed = SCORING_SEED): Float64Array {
  const m = meshShape({ polygon: outline }, 'fine', seed, sharpCorners);
  if (!m.ok) throw new Error(`could not mesh: ${m.detail}`);
  return solveDrum(m.mesh, { nev: 40, tol: 1e-8 }).values;
}

// The target spectrum of a hidden drum (see reference.ts).
export function referenceSpectrum(outline: Float64Array, sharpCorners: 'clip' | 'ear', seed = REFERENCE_SEED): Float64Array {
  return drumSpectrum(outline, sharpCorners, seed);
}

export const nodeEnv: InvestigatorEnv = {
  search: async (options, inits, onProgress) => {
    const g = multiStart(options, inits);
    let r = g.next();
    while (!r.done) {
      onProgress(r.value);
      r = g.next();
    }
    return r.value.best;
  },
  spectrum: async (o, corners) => drumSpectrum(o, corners),
};
