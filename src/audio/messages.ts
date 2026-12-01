import type { SynthParams } from './dsp/modal';

// Sent once per drum. rows[v * nModes + n] = phi_n(vertex v).
export interface DrumMessage {
  type: 'drum';
  id: string;
  lambdas: Float64Array;
  rows: Float32Array;
  nModes: number;
  nVertices: number;
  f0: number;
}

export interface ParamsMessage {
  type: 'params';
  params: Partial<Omit<SynthParams, 'f0'>>;
}

export interface TuneMessage {
  type: 'tune';
  id: string;
  f0: number;
}

// A point given as barycentric weights over one triangle's vertices, plus a velocity in [0, 1].
export interface StrikeMessage {
  type: 'strike';
  id: number;
  drum: string;
  vertices: [number, number, number];
  weights: [number, number, number];
  velocity: number;
}

export type ToWorklet = DrumMessage | ParamsMessage | TuneMessage | StrikeMessage;

export interface StartedMessage {
  type: 'started';
  strikes: { id: number; frame: number; stole: boolean }[];
  voices: number;
}

export type FromWorklet = StartedMessage;
