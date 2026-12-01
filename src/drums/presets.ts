import type { Mesh } from '../spectral/mesh';
import { gwwMesh } from '../spectral/meshgen/gww';
import { rectangleMesh } from '../spectral/meshgen/rectangle';

export interface PresetDrum {
  id: string;
  label: string;
  mesh: () => Mesh;
}

// Fixed drums the UI offers, in world units. Sizes are chosen so that f_1 lies in [F1_MIN, F1_MAX] as they are:
// pitch is never rescaled.
export const PRESET_DRUMS: readonly PresetDrum[] = [
  { id: 'square', label: 'square', mesh: () => rectangleMesh(1, 1, 54, 54) },
  { id: 'gwwA', label: 'GWW drum A', mesh: () => gwwMesh('A', 28) },
  { id: 'gwwB', label: 'GWW drum B', mesh: () => gwwMesh('B', 28) },
];
