import type { Level } from './drum';

export interface DrumJob {
  id: number;
  polygon: Float64Array;
  level: Level;
  seed: number;
  nev: number;
  sharpCorners?: 'clip' | 'ear';
}

export interface DrumJobDone {
  id: number;
  ok: true;
  level: Level;
  vertices: Float64Array;
  triangles: Int32Array;
  values: Float64Array;
  modes: Float64Array;
  nVertices: number;
  minAngle: number;
  meshMs: number;
  solveMs: number;
}

export interface DrumJobFailed {
  id: number;
  ok: false;
  reason: 'thin' | 'error';
  detail: string;
}

export type DrumJobResult = DrumJobDone | DrumJobFailed;
