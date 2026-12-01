import { distanceToSegment } from '../geom/polygon';
import { meshToTarget } from '../mesh/mesher';
import type { Mesh } from '../spectral/mesh';
import type { ShapeModel } from './shapeModel';

// Mean value coordinates (Floater 2003; Hormann and Floater 2006 for non-convex polygons) of an interior point:
// w_j = (tan(alpha_{j-1} / 2) + tan(alpha_j / 2)) / r_j, alpha_j the signed angle at x between P_j and P_{j+1},
// normalized to sum 1. They reproduce linear functions, so sum_j w_j P_j = x.
export function meanValueCoordinates(poly: ArrayLike<number>, x: number, y: number, out = new Float64Array(poly.length / 2)): Float64Array {
  const m = poly.length / 2;
  const tanHalf = new Float64Array(m);
  const r = new Float64Array(m);
  for (let j = 0; j < m; j++) r[j] = Math.hypot(poly[2 * j] - x, poly[2 * j + 1] - y);
  for (let j = 0; j < m; j++) {
    const k = (j + 1) % m;
    const ax = poly[2 * j] - x, ay = poly[2 * j + 1] - y;
    const bx = poly[2 * k] - x, by = poly[2 * k + 1] - y;
    // tan(alpha / 2) = sin alpha / (1 + cos alpha) = cross / (r_j r_k + dot)
    tanHalf[j] = (ax * by - ay * bx) / (r[j] * r[k] + ax * bx + ay * by);
  }
  let s = 0;
  for (let j = 0; j < m; j++) {
    out[j] = (tanHalf[(j + m - 1) % m] + tanHalf[j]) / r[j];
    s += out[j];
  }
  for (let j = 0; j < m; j++) out[j] /= s;
  return out;
}

// Polygon drum with free vertex positions, parameters [x_0, y_0, x_1, y_1, ...]. Mesh vertices follow the polygon
// through mean value coordinates taken on the reference polygon (the one last meshed): X_v = sum_j W_vj P_j, so
// dX_v/dP_j = W_vj (the same weight for both coordinates). Boundary vertices interpolate their edge linearly.
export class PolygonShape implements ShapeModel {
  readonly kind = 'polygon';
  params: Float64Array;
  mesh: Mesh = { vertices: new Float64Array(0), triangles: new Int32Array(0) };
  private W = new Float64Array(0); // [v * m + j]

  private constructor(params: Float64Array, readonly sharpCorners: 'clip' | 'ear') {
    this.params = params;
  }

  static create(polygon: ArrayLike<number>, sharpCorners: 'clip' | 'ear' = 'ear'): PolygonShape {
    return new PolygonShape(Float64Array.from(polygon), sharpCorners);
  }

  get corners(): number {
    return this.params.length / 2;
  }

  setParams(p: ArrayLike<number>): void {
    this.params.set(p);
    this.place();
  }

  private place(): void {
    const m = this.corners;
    const X = this.mesh.vertices;
    for (let v = 0; v < X.length / 2; v++) {
      let x = 0;
      let y = 0;
      for (let j = 0; j < m; j++) {
        const w = this.W[v * m + j];
        x += w * this.params[2 * j];
        y += w * this.params[2 * j + 1];
      }
      X[2 * v] = x;
      X[2 * v + 1] = y;
    }
  }

  pullGradient(g: Float64Array, out = new Float64Array(this.params.length)): Float64Array {
    const m = this.corners;
    out.fill(0);
    for (let v = 0; v < g.length / 2; v++) {
      const gx = g[2 * v];
      const gy = g[2 * v + 1];
      if (gx === 0 && gy === 0) continue;
      for (let j = 0; j < m; j++) {
        const w = this.W[v * m + j];
        out[2 * j] += w * gx;
        out[2 * j + 1] += w * gy;
      }
    }
    return out;
  }

  stepSize(dp: ArrayLike<number>): number {
    let worst = 0;
    for (let j = 0; j < this.corners; j++) worst = Math.max(worst, Math.hypot(dp[2 * j], dp[2 * j + 1]));
    return worst; // mean value coordinates are a partition of unity, so no vertex moves farther than the corners
  }

  remesh(target: number, max: number, seed: number): void {
    const r = meshToTarget(this.params, { target, max, seed, sharpCorners: this.sharpCorners });
    if (!r.ok) throw new Error(`remesh failed: ${r.detail}`);
    this.adopt(r.mesh, r.boundary);
  }

  // Takes a given mesh of the current polygon as the reference (for example the structured GWW meshes, on which the
  // two drums are exactly isospectral at the discrete level).
  adopt(mesh: Mesh, boundary: Uint8Array): void {
    const poly = this.params;
    const r = { mesh, boundary };
    const n = r.mesh.vertices.length / 2;
    const m = this.corners;
    this.W = new Float64Array(n * m);
    let scale = 0;
    for (const c of poly) scale = Math.max(scale, Math.abs(c));
    const tol = 1e-9 * Math.max(1, scale);
    const row = new Float64Array(m);
    for (let v = 0; v < n; v++) {
      const x = r.mesh.vertices[2 * v];
      const y = r.mesh.vertices[2 * v + 1];
      let placed = false;
      if (r.boundary[v]) {
        for (let j = 0; j < m && !placed; j++) {
          const k = (j + 1) % m;
          const [ax, ay, bx, by] = [poly[2 * j], poly[2 * j + 1], poly[2 * k], poly[2 * k + 1]];
          if (distanceToSegment(x, y, ax, ay, bx, by) > tol) continue;
          const L2 = (bx - ax) ** 2 + (by - ay) ** 2;
          const u = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / L2));
          this.W[v * m + j] = 1 - u;
          this.W[v * m + k] += u;
          placed = true;
        }
      }
      if (!placed) {
        meanValueCoordinates(poly, x, y, row);
        this.W.set(row, v * m);
      }
    }
    this.mesh = { vertices: new Float64Array(2 * n), triangles: r.mesh.triangles };
    this.place();
  }

  readonly dampingFloor = 1e-8;

  harmonic(): number {
    return 0;
  }

  // Translations and the rotation about the centroid of the corners.
  gauge(): Float64Array[] {
    const m = this.corners;
    let cx = 0;
    let cy = 0;
    for (let j = 0; j < m; j++) {
      cx += this.params[2 * j] / m;
      cy += this.params[2 * j + 1] / m;
    }
    const tx = new Float64Array(2 * m);
    const ty = new Float64Array(2 * m);
    const rot = new Float64Array(2 * m);
    for (let j = 0; j < m; j++) {
      tx[2 * j] = 1;
      ty[2 * j + 1] = 1;
      rot[2 * j] = -(this.params[2 * j + 1] - cy);
      rot[2 * j + 1] = this.params[2 * j] - cx;
    }
    return [tx, ty, rot];
  }

  outline(): Float64Array {
    return this.params.slice();
  }

  clone(): PolygonShape {
    const c = new PolygonShape(this.params.slice(), this.sharpCorners);
    c.W = this.W;
    c.mesh = { vertices: this.mesh.vertices.slice(), triangles: this.mesh.triangles };
    return c;
  }
}
