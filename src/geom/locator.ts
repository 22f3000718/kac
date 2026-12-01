import type { Mesh } from '../spectral/mesh';
import type { Location } from './locate';

// Point location on a uniform grid of about one cell per triangle. Each cell lists the triangles whose
// bounding box overlaps it (CSR layout), so a query tests a handful of triangles.
export class PointLocator {
  readonly stats: { nx: number; ny: number; meanPerCell: number; maxPerCell: number };
  private readonly x0: number;
  private readonly y0: number;
  private readonly inv: number; // 1 / cell size
  private readonly nx: number;
  private readonly ny: number;
  private readonly start: Int32Array;
  private readonly items: Int32Array;

  constructor(private readonly mesh: Mesh) {
    const v = mesh.vertices;
    const t = mesh.triangles;
    const nt = t.length / 3;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < v.length; i += 2) {
      x0 = Math.min(x0, v[i]);
      x1 = Math.max(x1, v[i]);
      y0 = Math.min(y0, v[i + 1]);
      y1 = Math.max(y1, v[i + 1]);
    }
    const w = Math.max(x1 - x0, 1e-300);
    const h = Math.max(y1 - y0, 1e-300);
    const cell = Math.sqrt((w * h) / Math.max(1, nt));
    this.x0 = x0;
    this.y0 = y0;
    this.inv = 1 / cell;
    this.nx = Math.max(1, Math.ceil(w / cell));
    this.ny = Math.max(1, Math.ceil(h / cell));
    const box = new Int32Array(4 * nt);
    const count = new Int32Array(this.nx * this.ny + 1);
    for (let e = 0; e < nt; e++) {
      const a = t[3 * e], b = t[3 * e + 1], c = t[3 * e + 2];
      const i0 = this.cx(Math.min(v[2 * a], v[2 * b], v[2 * c]));
      const i1 = this.cx(Math.max(v[2 * a], v[2 * b], v[2 * c]));
      const j0 = this.cy(Math.min(v[2 * a + 1], v[2 * b + 1], v[2 * c + 1]));
      const j1 = this.cy(Math.max(v[2 * a + 1], v[2 * b + 1], v[2 * c + 1]));
      box.set([i0, i1, j0, j1], 4 * e);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) count[j * this.nx + i + 1]++;
    }
    let maxPerCell = 0;
    for (let k = 1; k < count.length; k++) {
      maxPerCell = Math.max(maxPerCell, count[k]);
      count[k] += count[k - 1];
    }
    this.start = count.slice();
    this.items = new Int32Array(count[count.length - 1]);
    for (let e = 0; e < nt; e++) {
      for (let j = box[4 * e + 2]; j <= box[4 * e + 3]; j++) for (let i = box[4 * e]; i <= box[4 * e + 1]; i++) this.items[count[j * this.nx + i]++] = e;
    }
    this.stats = { nx: this.nx, ny: this.ny, meanPerCell: this.items.length / (this.nx * this.ny), maxPerCell };
  }

  private cx(x: number): number {
    return Math.min(this.nx - 1, Math.max(0, Math.floor((x - this.x0) * this.inv)));
  }

  private cy(y: number): number {
    return Math.min(this.ny - 1, Math.max(0, Math.floor((y - this.y0) * this.inv)));
  }

  // Triangle containing (x, y) and its barycentric coordinates; null outside the mesh.
  locate(x: number, y: number): Location | null {
    if (!(x >= this.x0 && y >= this.y0 && x <= this.x0 + this.nx / this.inv && y <= this.y0 + this.ny / this.inv)) return null;
    const v = this.mesh.vertices;
    const t = this.mesh.triangles;
    const k = this.cy(y) * this.nx + this.cx(x);
    const eps = -1e-12;
    for (let p = this.start[k]; p < this.start[k + 1]; p++) {
      const e = 3 * this.items[p];
      const a = t[e], b = t[e + 1], c = t[e + 2];
      const ax = v[2 * a], ay = v[2 * a + 1];
      const bx = v[2 * b], by = v[2 * b + 1];
      const cx = v[2 * c], cy = v[2 * c + 1];
      const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      const wb = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / det;
      const wc = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / det;
      const wa = 1 - wb - wc;
      if (wa >= eps && wb >= eps && wc >= eps) return { triangle: e / 3, vertices: [a, b, c], weights: [wa, wb, wc] };
    }
    return null;
  }
}
