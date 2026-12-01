import { meshToTarget, type MeshResult } from '../mesh/mesher';
import { COARSE, FINE, type DrawnShape } from './stroke';

export type Level = 'coarse' | 'fine';

// The drawn outline at live-play resolution: coarse (~700 vertices, playable at once) or fine (<= 3000 vertices).
// Sharp corners were already cut by strokeToShape, so the mesh boundary is the outline itself.
export function meshShape(shape: Pick<DrawnShape, 'polygon'>, level: Level, seed = 1): MeshResult {
  return meshToTarget(shape.polygon, { ...(level === 'coarse' ? COARSE : FINE), seed, sharpCorners: 'clip' });
}
