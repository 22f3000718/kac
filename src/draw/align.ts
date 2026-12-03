import type { DrumData } from '../audio/dsp/modal';
import type { PointLocator } from '../geom/locator';
import type { Mesh } from '../spectral/mesh';

// Eigenvectors are defined up to sign. Before the fine drum replaces the coarse one, flip each fine mode whose
// overlap sum_v phi_fine(v) phi_coarse(v) with the coarse mode of the same index is negative (coarse modes
// interpolated at the fine vertices), so the picture of voices still ringing does not change sign at the swap.
// Returns the number of modes flipped. Exactly degenerate pairs are not rotated into alignment.
export function alignSigns(fine: DrumData, fineMesh: Mesh, coarse: DrumData, coarseLocator: PointLocator): number {
  const N = Math.min(fine.nModes, coarse.nModes);
  const dot = new Float64Array(N);
  const v = fineMesh.vertices;
  for (let i = 0; i < fine.nVertices; i++) {
    const hit = coarseLocator.locate(v[2 * i], v[2 * i + 1]);
    if (!hit) continue;
    for (let n = 0; n < N; n++) {
      let c = 0;
      for (let k = 0; k < 3; k++) c += hit.weights[k] * coarse.rows[hit.vertices[k] * coarse.nModes + n];
      dot[n] += c * fine.rows[i * fine.nModes + n];
    }
  }
  let flipped = 0;
  for (let n = 0; n < N; n++) {
    if (dot[n] >= 0) continue;
    flipped++;
    for (let i = 0; i < fine.nVertices; i++) fine.rows[i * fine.nModes + n] = -fine.rows[i * fine.nModes + n];
    // Negation commutes exactly with the gradient recovery, so flipped gradients equal recomputed ones.
    if (fine.grads) for (const g of [fine.grads.gx, fine.grads.gy]) for (let i = 0; i < fine.nVertices; i++) g[i * fine.nModes + n] = -g[i * fine.nModes + n];
  }
  return flipped;
}
