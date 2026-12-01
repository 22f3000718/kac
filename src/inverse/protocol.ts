import type { InitialShape, Progress, SearchOptions, SearchResult } from './search';

export interface StartMessage {
  type: 'start';
  id: number;
  options: SearchOptions;
  inits: InitialShape[]; // one per start; the best coarse result is polished
}

export interface CancelMessage {
  type: 'cancel';
  id: number;
}

export type ToInverse = StartMessage | CancelMessage;

export type FromInverse =
  | { type: 'progress'; id: number; progress: Progress }
  | { type: 'done'; id: number; best: SearchResult; starts: SearchResult[] }
  | { type: 'cancelled'; id: number }
  | { type: 'error'; id: number; error: string };
