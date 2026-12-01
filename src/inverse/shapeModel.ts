import { triAnglesFlat } from '../mesh/mesher';
import { signedArea2, type Mesh } from '../spectral/mesh';

// A shape family with a fixed-topology mesh: parameters move the mesh vertices through a smooth deformation map.
export interface ShapeModel {
  readonly kind: 'smooth' | 'polygon';
  readonly params: Float64Array;
  readonly mesh: Mesh; // current vertex positions; topology fixed until the next remesh
  setParams(p: ArrayLike<number>): void;
  // dlambda/dp from dlambda/dX (vertex gradient g, length 2 nV): sum_v g_v . dX_v/dp.
  pullGradient(g: Float64Array, out?: Float64Array): Float64Array;
  // Largest vertex displacement for a parameter step (linearized), for step control.
  stepSize(dp: ArrayLike<number>): number;
  // New quality mesh of the current shape at about `target` vertices (at most max); the map is rebuilt around it.
  remesh(target: number, max: number, seed: number): void;
  // Closed outline of the current shape (counter-clockwise).
  outline(samples?: number): Float64Array;
  clone(): ShapeModel;
  // Parameter directions the spectrum cannot see at all (rigid motions), for the damping.
  gauge(): Float64Array[];
  // Floor of the damping diagonal relative to its largest entry: high where the parameterization has directions the
  // spectrum sees only to second order (the k = 1 harmonics of the smooth shape, a translation to first order).
  readonly dampingFloor: number;
  // Harmonic order of parameter p (0 for size and for polygon corners), for continuation in shape detail.
  harmonic(p: number): number;
}

export function minAngleDeg(mesh: Mesh): number {
  let worst = Infinity;
  const t = mesh.triangles;
  for (let e = 0; e < t.length; e += 3) worst = Math.min(worst, triAnglesFlat(mesh.vertices, t[e], t[e + 1], t[e + 2]));
  return (worst * 180) / Math.PI;
}

export function meshValid(mesh: Mesh): boolean {
  const t = mesh.triangles;
  for (let e = 0; e < t.length; e += 3) if (!(signedArea2(mesh.vertices, t[e], t[e + 1], t[e + 2]) > 0)) return false;
  return true;
}
