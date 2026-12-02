import { describe, expect, it, vi } from 'vitest';
import { meshShape } from '../src/draw/drum';
import type { SearchResult } from '../src/inverse/search';
import { multiStart } from '../src/inverse/search';
import { shapeError } from '../src/inverse/shapeError';
import { SmoothShape } from '../src/inverse/smoothShape';
import { hiddenDrumParams, solveRequest } from '../src/mystery/request';
import { solveDrum } from '../src/spectral/solve';
import { drain } from './inverseTrials';

const GAME = 11;

// Blind run: receives the spectrum as JSON text only. Fresh module instances (vi.resetModules before the call), so no
// module-level state from the run with the hidden drum can reach it, and the request is structured-cloned as
// postMessage sends it to the solver worker on the page.
async function blindSolve(wire: string): Promise<SearchResult> {
  const { solveRequest: request } = await import('../src/mystery/request');
  const { multiStart: ms } = await import('../src/inverse/search');
  const req = structuredClone(request(JSON.parse(wire) as number[], GAME));
  return drain(ms(req.options, req.inits)).best;
}

describe('leak audit: the mystery solve uses the spectrum only', () => {
  it('a solve given only the spectrum, with the hidden drum unreachable, is bit-identical to the page solve', async () => {
    // The page's run: hidden drum meshed and solved as the drawing worker does (fine level, seed 1, tol 1e-8).
    const shape = SmoothShape.create(3, hiddenDrumParams(GAME));
    const outline = shape.outline(256);
    const m = meshShape({ polygon: outline }, 'fine', 1, 'clip');
    if (!m.ok) throw new Error(m.detail);
    const t = solveDrum(m.mesh, { nev: 40, tol: 1e-8 }).values;
    const req = solveRequest(t, GAME);
    // What crosses to the solver: the target eigenvalues and a start built from them, numbers only.
    expect(Object.keys(req.options)).toEqual(['target']);
    expect(JSON.stringify(req)).toMatch(/^[{}[\]":,\w.\-+]*$/);
    const withHidden = drain(multiStart(req.options, req.inits)).best;

    const wire = JSON.stringify(Array.from(t));
    vi.resetModules();
    const blind = await blindSolve(wire);

    const err = shapeError(outline, blind.outline).error;
    console.log(`game ${GAME}: rms ${blind.rms.toExponential(3)}, shape error ${(100 * err).toFixed(2)}%, ${blind.iterations} iterations, ${blind.solves} solves; outlines, residuals and eigenvalues bit-identical`);
    expect(Array.from(blind.outline)).toEqual(Array.from(withHidden.outline));
    expect(Array.from(blind.params)).toEqual(Array.from(withHidden.params));
    expect(Array.from(blind.lambdas)).toEqual(Array.from(withHidden.lambdas));
    expect(blind.rms).toBe(withHidden.rms);
    expect(blind.iterations).toBe(withHidden.iterations);
    expect(err).toBeLessThan(0.02);
  });
});
