import type { SynthParams } from './dsp/modal';

// Sent once per drum. rows[v * nModes + n] = phi_n(vertex v).
export interface DrumMessage {
  type: 'drum';
  id: string;
  lambdas: Float64Array;
  rows: Float32Array;
  nModes: number;
  nVertices: number;
}

// Forgets a drum; voices already ringing on it keep its data until they end.
export interface UnloadMessage {
  type: 'unload';
  id: string;
}

export interface ParamsMessage {
  type: 'params';
  params: Partial<SynthParams>;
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

export type ToWorklet = DrumMessage | UnloadMessage | ParamsMessage | StrikeMessage;

// When a strike started (audio frame) and which voices it ended: no amplitude data comes back.
export interface StartedStrike {
  id: number;
  frame: number;
  stole: boolean;
  stolenId: number | null;
  dropped: number[];
}

export interface StartedMessage {
  type: 'started';
  strikes: StartedStrike[];
  voices: number;
}

export type FromWorklet = StartedMessage;
