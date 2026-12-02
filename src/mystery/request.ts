import { diskRadiusFor, nearCircle, type InitialShape, type SearchOptions } from '../inverse/search';
import { mulberry32 } from '../spectral/rng';

// The hidden drum of game number `seed`: K = 3, moderate amplitude, size for f_1 around 100 to 200 Hz.
export function hiddenDrumParams(seed: number): number[] {
  const rnd = mulberry32(seed);
  const params = [Math.log(0.75 + 0.2 * rnd())];
  for (let k = 1; k <= 3; k++) params.push(((2 * rnd() - 1) * 0.25) / k, ((2 * rnd() - 1) * 0.25) / k);
  return params;
}

// What the solver is given for game `seed`: the spectrum and a start derived from it. Nothing else about the hidden
// drum is an input here, by signature.
export function solveRequest(spectrum: ArrayLike<number>, seed: number): { options: SearchOptions; inits: InitialShape[] } {
  const t = Array.from(spectrum);
  // Start seed (game + 1) * 7 + 1: the starts M5 was measured with.
  return { options: { target: t }, inits: [nearCircle(t[0], 6, mulberry32((seed + 1) * 7 + 1))] };
}

// World radius the answer panel frames, from the spectrum alone (a disk with the same fundamental, plus room for the
// elongation of a K = 3 shape).
export function answerViewRadius(spectrum: ArrayLike<number>): number {
  return 1.7 * diskRadiusFor(spectrum[0]);
}
