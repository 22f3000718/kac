import type { DrumJob, DrumJobResult } from '../draw/protocol';
import { InverseSolver } from '../inverse/client';
import { nearCircle, type InitialShape, type Progress, type SearchOptions, type SearchResult } from '../inverse/search';
import { mulberry32 } from '../spectral/rng';

// Worker pools for the investigator: searches (one InverseSolver worker each) and fine-mesh solves (drawing
// workers), so several starts run at once. Size: up to hardwareConcurrency - 1, leaving a core for the page.

export const poolSize = (want: number) => Math.max(1, Math.min(want, (navigator.hardwareConcurrency || 2) - 1));

class Gate<T> {
  private readonly waiting: ((x: T) => void)[] = [];
  constructor(private readonly free: T[]) {}
  acquire(): Promise<T> {
    const x = this.free.pop();
    return x !== undefined ? Promise.resolve(x) : new Promise((r) => this.waiting.push(r));
  }
  release(x: T): void {
    const w = this.waiting.shift();
    if (w) w(x);
    else this.free.push(x);
  }
}

export class SearchPool {
  private readonly solvers: InverseSolver[];
  private readonly gate: Gate<InverseSolver>;
  private readonly active = new Set<{ cancel(): void }>();
  constructor(n: number) {
    this.solvers = Array.from({ length: n }, () => new InverseSolver());
    this.gate = new Gate([...this.solvers]);
    // Warm-up: a three-iteration coarse search on a disk's spectrum compiles the search code in each worker before the
    // first investigation (a real search started meanwhile simply replaces it).
    const disk = [9.036, 22.94, 22.94, 41.21]; // (j_mk / 0.8)^2
    for (const s of this.solvers) s.start({ target: disk, nModes: 4, fine: null, maxIter: 3 }, [nearCircle(disk[0], 6, mulberry32(1), 0.02)]).done.catch(() => undefined);
  }
  get size(): number {
    return this.solvers.length;
  }
  async run(options: SearchOptions, inits: InitialShape[], onProgress: (p: Progress) => void): Promise<SearchResult> {
    const s = await this.gate.acquire();
    const h = s.start(options, inits, onProgress);
    this.active.add(h);
    try {
      return (await h.done).best;
    } finally {
      this.active.delete(h);
      this.gate.release(s);
    }
  }
  cancelAll(): void {
    for (const h of [...this.active]) h.cancel();
  }
}

type Done = Extract<DrumJobResult, { ok: true }>;

// Fine-mesh solves (mesh + 40 eigenpairs) in parallel drawing workers. Cancelling terminates busy workers.
export class SpectrumPool {
  private readonly gate: Gate<number>;
  private readonly workers: Worker[] = [];
  private readonly pending = new Map<number, { id: number; resolve: (r: Done) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  constructor(n: number) {
    for (let i = 0; i < n; i++) this.workers.push(this.spawn(i));
    this.gate = new Gate(this.workers.map((_, i) => i));
    // Warm-up: one small fine solve per worker (job id 0, its answer ignored).
    const m = 48;
    const disk = Float64Array.from({ length: 2 * m }, (_, i) => 0.8 * (i % 2 === 0 ? Math.cos((Math.PI * i) / m) : Math.sin((Math.PI * (i - 1)) / m)));
    for (const w of this.workers) w.postMessage({ id: 0, polygon: disk.slice(), level: 'coarse', seed: 1, nev: 40 } satisfies DrumJob);
  }
  private spawn(slot: number): Worker {
    const w = new Worker(new URL('../draw/worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (ev: MessageEvent<DrumJobResult>) => {
      const p = this.pending.get(slot);
      if (!p || p.id !== ev.data.id) return; // the warm-up reply, or a stale one
      this.pending.delete(slot);
      if (ev.data.ok) p.resolve(ev.data);
      else p.reject(new Error(ev.data.detail));
    };
    w.onerror = (ev) => {
      const p = this.pending.get(slot);
      this.pending.delete(slot);
      p?.reject(new Error(ev.message));
    };
    return w;
  }
  async solve(polygon: Float64Array, sharpCorners: 'clip' | 'ear', seed: number): Promise<Done> {
    const slot = await this.gate.acquire();
    try {
      return await new Promise<Done>((resolve, reject) => {
        const job: DrumJob = { id: this.nextId++, polygon: polygon.slice(), level: 'fine', seed, nev: 40, sharpCorners };
        this.pending.set(slot, { id: job.id, resolve, reject });
        this.workers[slot].postMessage(job, [job.polygon.buffer]);
      });
    } finally {
      this.gate.release(slot);
    }
  }
  cancelAll(): void {
    for (const [slot, p] of [...this.pending]) {
      this.workers[slot].terminate();
      this.workers[slot] = this.spawn(slot);
      this.pending.delete(slot);
      p.reject(new Error('cancelled'));
    }
  }
}
