import type { SolveOptions, SolveTimings } from './solve';

export interface SolveRequest {
  id: number;
  vertices: Float64Array;
  triangles: Int32Array;
  options: SolveOptions;
}

export interface SolveSuccess {
  id: number;
  ok: true;
  values: Float64Array;
  modes: Float64Array;
  nVertices: number;
  nFree: number;
  converged: boolean;
  krylovDim: number;
  timings: SolveTimings;
}

export interface SolveFailure {
  id: number;
  ok: false;
  error: string;
}

export type SolveResponse = SolveSuccess | SolveFailure;
