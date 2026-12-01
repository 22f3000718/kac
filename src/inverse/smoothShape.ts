import { perimeter, signedArea } from '../geom/polygon';
import { meshToTarget, spacingFor } from '../mesh/mesher';
import type { Mesh } from '../spectral/mesh';
import type { ShapeModel } from './shapeModel';

// Star-shaped drum r(theta) = r0 exp(sum_{k<=K} a_k cos k theta + b_k sin k theta). Parameters
// [log r0, a_1, b_1, ..., a_K, b_K].
// Deformation map from reference points (rho, theta), rho in [0, 1]: X = rho r(theta) (cos theta, sin theta).
// It is linear in rho, so it is always invertible (rho = |X| / r(theta)), maps the unit circle onto the outline, and is
// smooth in the parameters: every parameter enters as X times a scalar, dX/dp = X B_p(theta), with B = 1 for log r0
// and cos k theta, sin k theta for a_k, b_k. Its shear is bounded by |r'| / r; the search remeshes when angles drop.
export class SmoothShape implements ShapeModel {
  readonly kind = 'smooth';
  params: Float64Array;
  mesh: Mesh = { vertices: new Float64Array(0), triangles: new Int32Array(0) };
  private basis = new Float64Array(0); // [v * nParams + p] = B_p(theta_v)
  private rho = new Float64Array(0);
  private theta = new Float64Array(0);

  private constructor(readonly K: number, params: Float64Array) {
    this.params = params;
  }

  static create(K: number, params?: ArrayLike<number>): SmoothShape {
    const p = new Float64Array(1 + 2 * K);
    if (params) p.set(Array.from(params).slice(0, p.length));
    return new SmoothShape(K, p);
  }

  get nParams(): number {
    return this.params.length;
  }

  radius(theta: number): number {
    let s = this.params[0];
    for (let k = 1; k <= this.K; k++) s += this.params[2 * k - 1] * Math.cos(k * theta) + this.params[2 * k] * Math.sin(k * theta);
    return Math.exp(s);
  }

  setParams(p: ArrayLike<number>): void {
    this.params.set(p);
    this.place();
  }

  private place(): void {
    const P = this.nParams;
    const out = this.mesh.vertices;
    for (let v = 0; v < this.rho.length; v++) {
      let s = 0;
      for (let p = 0; p < P; p++) s += this.params[p] * this.basis[v * P + p];
      const r = this.rho[v] * Math.exp(s);
      out[2 * v] = r * Math.cos(this.theta[v]);
      out[2 * v + 1] = r * Math.sin(this.theta[v]);
    }
  }

  pullGradient(g: Float64Array, out = new Float64Array(this.nParams)): Float64Array {
    const P = this.nParams;
    const X = this.mesh.vertices;
    out.fill(0);
    for (let v = 0; v < this.rho.length; v++) {
      const s = g[2 * v] * X[2 * v] + g[2 * v + 1] * X[2 * v + 1];
      if (s === 0) continue;
      for (let p = 0; p < P; p++) out[p] += s * this.basis[v * P + p];
    }
    return out;
  }

  stepSize(dp: ArrayLike<number>): number {
    const P = this.nParams;
    const X = this.mesh.vertices;
    let worst = 0;
    for (let v = 0; v < this.rho.length; v++) {
      let s = 0;
      for (let p = 0; p < P; p++) s += dp[p] * this.basis[v * P + p];
      worst = Math.max(worst, Math.abs(s) * Math.hypot(X[2 * v], X[2 * v + 1]));
    }
    return worst;
  }

  readonly dampingFloor = 1e-3;

  harmonic(p: number): number {
    return Math.ceil(p / 2);
  }

  // Rotation: theta -> theta - d shifts a_k cos k theta + b_k sin k theta by d (k b_k, -k a_k).
  gauge(): Float64Array[] {
    const g = new Float64Array(this.nParams);
    for (let k = 1; k <= this.K; k++) {
      g[2 * k - 1] = k * this.params[2 * k];
      g[2 * k] = -k * this.params[2 * k - 1];
    }
    return [g];
  }

  outline(samples = 256): Float64Array {
    const out = new Float64Array(2 * samples);
    for (let i = 0; i < samples; i++) {
      const th = (2 * Math.PI * i) / samples;
      const r = this.radius(th);
      out[2 * i] = r * Math.cos(th);
      out[2 * i + 1] = r * Math.sin(th);
    }
    return out;
  }

  remesh(target: number, max: number, seed: number): void {
    // Boundary nodes exactly on the curve, at angles spaced by arc length ~0.9 h.
    const N = 4096;
    const dense = this.outline(N);
    const h = spacingFor(signedArea(dense), perimeter(dense), target);
    const cum = new Float64Array(N + 1);
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      cum[i + 1] = cum[i] + Math.hypot(dense[2 * j] - dense[2 * i], dense[2 * j + 1] - dense[2 * i + 1]);
    }
    const m = Math.max(8, Math.round(cum[N] / (0.9 * h)));
    const poly = new Float64Array(2 * m);
    for (let q = 0, i = 0; q < m; q++) {
      const sq = (q * cum[N]) / m;
      while (cum[i + 1] < sq) i++;
      const th = (2 * Math.PI * (i + (sq - cum[i]) / (cum[i + 1] - cum[i]))) / N;
      const r = this.radius(th);
      poly[2 * q] = r * Math.cos(th);
      poly[2 * q + 1] = r * Math.sin(th);
    }
    const r = meshToTarget(poly, { target, max, seed, sharpCorners: 'clip' });
    if (!r.ok) throw new Error(`remesh failed: ${r.detail}`);
    const n = r.mesh.vertices.length / 2;
    const P = this.nParams;
    this.rho = new Float64Array(n);
    this.theta = new Float64Array(n);
    this.basis = new Float64Array(n * P);
    for (let v = 0; v < n; v++) {
      const x = r.mesh.vertices[2 * v];
      const y = r.mesh.vertices[2 * v + 1];
      const th = Math.atan2(y, x);
      this.theta[v] = th;
      // Boundary vertices go onto the outline itself (rho = 1); the mesher put them on chords of it.
      this.rho[v] = r.boundary[v] ? 1 : Math.hypot(x, y) / this.radius(th);
      this.basis[v * P] = 1;
      for (let k = 1; k <= this.K; k++) {
        this.basis[v * P + 2 * k - 1] = Math.cos(k * th);
        this.basis[v * P + 2 * k] = Math.sin(k * th);
      }
    }
    this.mesh = { vertices: new Float64Array(2 * n), triangles: r.mesh.triangles };
    this.place();
  }

  clone(): SmoothShape {
    const c = new SmoothShape(this.K, this.params.slice());
    c.basis = this.basis;
    c.rho = this.rho;
    c.theta = this.theta;
    c.mesh = { vertices: this.mesh.vertices.slice(), triangles: this.mesh.triangles };
    return c;
  }
}
