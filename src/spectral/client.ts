import type { Mesh } from './mesh';
import type { SolveRequest, SolveResponse, SolveSuccess } from './protocol';
import type { SolveOptions } from './solve';

// Promise wrapper around the spectral Web Worker. Requests are answered in order of arrival.
export class SpectralWorker {
  private readonly worker: Worker;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (r: SolveSuccess) => void; reject: (e: Error) => void }>();

  constructor() {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (ev: MessageEvent<SolveResponse>) => {
      const p = this.pending.get(ev.data.id);
      if (!p) return;
      this.pending.delete(ev.data.id);
      if (ev.data.ok) p.resolve(ev.data);
      else p.reject(new Error(ev.data.error));
    };
    this.worker.onerror = (ev) => {
      for (const p of this.pending.values()) p.reject(new Error(ev.message));
      this.pending.clear();
    };
  }

  solve(mesh: Mesh, options: SolveOptions = {}): Promise<SolveSuccess> {
    const id = this.nextId++;
    const req: SolveRequest = { id, vertices: mesh.vertices.slice(), triangles: mesh.triangles.slice(), options };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage(req, [req.vertices.buffer, req.triangles.buffer]);
    });
  }

  terminate(): void {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error('worker terminated'));
    this.pending.clear();
  }
}
