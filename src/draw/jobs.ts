import type { Level } from './drum';
import type { DrumJob, DrumJobResult } from './protocol';

export class Cancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

interface Slot {
  worker: Worker;
  pending: { id: number; resolve: (r: DrumJobResult) => void; reject: (e: Error) => void } | null;
}

// One worker per level, so the coarse and fine solves run in parallel. A solve cannot be interrupted inside the
// worker, so cancel() terminates busy workers and starts fresh ones (warm again before the next stroke ends).
export class DrumJobs {
  private readonly slots: Record<Level, Slot>;
  private nextId = 1;

  constructor() {
    this.slots = { coarse: this.spawn('coarse'), fine: this.spawn('fine') };
  }

  private spawn(level: Level): Slot {
    const slot: Slot = { worker: new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }), pending: null };
    // Warm-up: one small solve compiles the mesher and solver before the first real stroke ends (job id 0, ignored).
    const n = 48;
    const disk = Float64Array.from({ length: 2 * n }, (_, i) => 0.8 * (i % 2 === 0 ? Math.cos((Math.PI * i) / n) : Math.sin((Math.PI * (i - 1)) / n)));
    const warm: DrumJob = { id: 0, polygon: disk, level, seed: 1, nev: 40 };
    slot.worker.postMessage(warm, [disk.buffer]);
    slot.worker.onmessage = (ev: MessageEvent<DrumJobResult>) => {
      const p = slot.pending;
      if (!p || p.id !== ev.data.id) return;
      slot.pending = null;
      p.resolve(ev.data);
    };
    slot.worker.onerror = (ev) => {
      const p = slot.pending;
      slot.pending = null;
      p?.reject(new Error(ev.message));
    };
    return slot;
  }

  run(level: Level, polygon: Float64Array, nev = 40, seed = 1, sharpCorners: 'clip' | 'ear' = 'clip'): Promise<DrumJobResult> {
    const slot = this.slots[level];
    if (slot.pending) this.cancel(level);
    const s = this.slots[level];
    const job: DrumJob = { id: this.nextId++, polygon: polygon.slice(), level, seed, nev, sharpCorners };
    return new Promise((resolve, reject) => {
      s.pending = { id: job.id, resolve, reject };
      s.worker.postMessage(job, [job.polygon.buffer]);
    });
  }

  get busy(): boolean {
    return this.slots.coarse.pending !== null || this.slots.fine.pending !== null;
  }

  // Stops any job in progress; its promise rejects with Cancelled.
  cancel(level?: Level): number {
    let n = 0;
    for (const l of level ? [level] : (['coarse', 'fine'] as const)) {
      const slot = this.slots[l];
      if (!slot.pending) continue;
      slot.worker.terminate();
      slot.pending.reject(new Cancelled());
      this.slots[l] = this.spawn(l);
      n++;
    }
    return n;
  }

  terminate(): void {
    this.cancel();
    this.slots.coarse.worker.terminate();
    this.slots.fine.worker.terminate();
  }
}
