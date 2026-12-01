import type { FromInverse, ToInverse } from './protocol';
import type { InitialShape, Progress, SearchOptions, SearchResult } from './search';

export interface SearchHandle {
  readonly id: number;
  readonly done: Promise<{ best: SearchResult; starts: SearchResult[] }>; // rejects with 'cancelled' or the error
  cancel(): void;
}

// Main-thread side of the shape search. One search at a time; starting another cancels the one running.
// This is the API M6 drives: start(options, inits, onProgress) -> handle with done and cancel().
export class InverseSolver {
  private readonly worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  private nextId = 1;
  private active: { id: number; onProgress?: (p: Progress) => void; resolve: (r: { best: SearchResult; starts: SearchResult[] }) => void; reject: (e: Error) => void } | null = null;

  constructor() {
    this.worker.onmessage = (ev: MessageEvent<FromInverse>) => {
      const m = ev.data;
      const a = this.active;
      if (!a || a.id !== m.id) return;
      if (m.type === 'progress') a.onProgress?.(m.progress);
      else {
        this.active = null;
        if (m.type === 'done') a.resolve({ best: m.best, starts: m.starts });
        else a.reject(new Error(m.type === 'cancelled' ? 'cancelled' : m.error));
      }
    };
  }

  start(options: SearchOptions, inits: InitialShape[], onProgress?: (p: Progress) => void): SearchHandle {
    if (this.active) this.cancelActive();
    const id = this.nextId++;
    const done = new Promise<{ best: SearchResult; starts: SearchResult[] }>((resolve, reject) => {
      this.active = { id, onProgress, resolve, reject };
    });
    this.send({ type: 'start', id, options: { ...options, target: Array.from(options.target) }, inits });
    return { id, done, cancel: () => this.active?.id === id && this.cancelActive() };
  }

  private cancelActive(): void {
    const a = this.active;
    if (!a) return;
    this.send({ type: 'cancel', id: a.id });
    this.active = null;
    a.reject(new Error('cancelled'));
  }

  private send(m: ToInverse): void {
    this.worker.postMessage(m);
  }

  terminate(): void {
    this.cancelActive();
    this.worker.terminate();
  }
}
