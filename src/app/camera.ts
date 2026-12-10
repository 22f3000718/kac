import { lookAt, multiply, perspective, pickPlane, type Mat4 } from '../render/gl';
import { springStep, type SpringState } from './spring';

// One perspective camera for every view. Looking straight down (tilt 0) it maps the plane z = 0 to the screen with a
// uniform scale, so drawing happens in exact screen space; tilted, the membrane's displacement becomes visible.

export interface Rect {
  x: number; // CSS px within the canvas
  y: number;
  w: number;
  h: number;
}

export interface Cam {
  tx: number; // look-at point on z = 0 (world units)
  ty: number;
  dist: number; // eye distance from the look-at point
  tilt: number; // radians from straight down
  yaw?: number; // radians about the vertical axis through the look-at point
}

export const FOV = 0.6;
export const TILT = 0.85; // about 49 degrees: the membrane reads as a surface and the outline as a shape

// Straight down at the rect's centre, with pxPerUnit CSS px per world unit at z = 0. World (X, Y) = (px, -py) / scale
// relative to the canvas's top-left corner, as the drawing pipeline uses.
export function topDown(r: Rect, pxPerUnit: number): Cam {
  return { tx: (r.x + r.w / 2) / pxPerUnit, ty: -(r.y + r.h / 2) / pxPerUnit, dist: r.h / 2 / pxPerUnit / Math.tan(FOV / 2), tilt: 0 };
}

// Tilted view of a drum of radius R around (cx, cy), filling about 70% of the rect's smaller side.
export function tilted(r: Rect, cx: number, cy: number, R: number, tilt = TILT): Cam {
  const fit = Math.min(1, r.w / r.h);
  return { tx: cx, ty: cy, dist: (1.1 * R) / Math.tan(FOV / 2) / fit, tilt };
}

export function viewProj(c: Cam, r: Rect): Mat4 {
  const s = Math.sin(c.tilt);
  const k = Math.cos(c.tilt);
  const sy = Math.sin(c.yaw ?? 0);
  const cy = Math.cos(c.yaw ?? 0);
  // Yaw 0: the eye is south of the target (-y), up points north; yaw rotates both about z.
  const eye = [c.tx + c.dist * s * sy, c.ty - c.dist * s * cy, c.dist * k];
  return multiply(perspective(FOV, r.w / r.h, c.dist / 50, c.dist * 4), lookAt(eye, [c.tx, c.ty, 0], [-k * sy, k * cy, s]));
}

export interface Parallax {
  yaw: number;
  pitch: number;
}

// Pointer parallax, scaled by how far the camera is tilted: a top-down camera stays exact (drawing happens there).
export function withParallax(c: Cam, p: Parallax): Cam {
  const w = Math.min(1, Math.max(0, c.tilt / TILT));
  return w === 0 ? c : { ...c, yaw: (c.yaw ?? 0) + w * p.yaw, tilt: c.tilt + w * p.pitch };
}

// World point -> CSS px within the canvas.
export function project(vp: Mat4, r: Rect, X: number, Y: number, Z = 0): [number, number] {
  const x = vp[0] * X + vp[4] * Y + vp[8] * Z + vp[12];
  const y = vp[1] * X + vp[5] * Y + vp[9] * Z + vp[13];
  const w = vp[3] * X + vp[7] * Y + vp[11] * Z + vp[15];
  return [r.x + ((x / w + 1) / 2) * r.w, r.y + ((1 - y / w) / 2) * r.h];
}

// An outline (world x, y pairs at z = 0) in CSS px.
export function projectAll(vp: Mat4, r: Rect, o: ArrayLike<number>): number[] {
  const out: number[] = [];
  for (let i = 0; i < o.length; i += 2) out.push(...project(vp, r, o[i], o[i + 1]));
  return out;
}

// CSS px within the canvas -> world point on z = 0.
export function pick(vp: Mat4, r: Rect, px: number, py: number): [number, number] | null {
  return pickPlane(vp, ((px - r.x) / r.w) * 2 - 1, 1 - ((py - r.y) / r.h) * 2);
}

// A camera on critically damped springs (tx, ty, log distance, tilt, yaw); jumps under prefers-reduced-motion.
// set(c, ms) settles in about ms. Once within a hair of the target it snaps to it exactly, so a top-down camera
// keeps its exact screen mapping.
export class CameraRig {
  private to: Cam;
  private readonly s: SpringState[];
  private omega = 1;
  private last = NaN;
  private settled = true;
  constructor(c: Cam) {
    this.to = c;
    this.s = this.vec(c).map((x) => ({ x, v: 0 }));
  }
  private vec(c: Cam): number[] {
    return [c.tx, c.ty, Math.log(c.dist), c.tilt, c.yaw ?? 0];
  }
  get target(): Cam {
    return this.to;
  }
  set(c: Cam, ms: number, now: number, reducedMotion: boolean): void {
    this.at(now);
    this.to = c;
    if (reducedMotion || ms <= 0) {
      this.vec(c).forEach((x, i) => Object.assign(this.s[i], { x, v: 0 }));
      this.settled = true;
      return;
    }
    this.omega = 6.64 / (ms / 1000);
    this.settled = false;
  }
  at(now: number): Cam {
    const dt = Number.isNaN(this.last) ? 0 : Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    if (!this.settled) {
      const t = this.vec(this.to);
      let done = true;
      t.forEach((x, i) => {
        springStep(this.s[i], x, this.omega, 1, dt);
        const tol = i < 2 ? 1e-4 * this.to.dist : 1e-4;
        if (Math.abs(this.s[i].x - x) > tol || Math.abs(this.s[i].v) > 10 * tol) done = false;
      });
      if (done) {
        t.forEach((x, i) => Object.assign(this.s[i], { x, v: 0 }));
        this.settled = true;
      }
    }
    if (this.settled) return this.to;
    const [tx, ty, ld, tilt, yaw] = this.s.map((q) => q.x);
    return { tx, ty, dist: Math.exp(ld), tilt, yaw };
  }
  moving(now: number): boolean {
    this.at(now);
    return !this.settled;
  }
}

// A tilted camera that fits the given world points (x, y pairs at z = 0, and again lifted by zHead for the moving
// membrane) inside rect inset by pad px: the eye distance is found by bisection on the projected bounds, then the
// look-at point is shifted so the projection is centred.
// With dist given, only the centring is done (several drums at one scale). wobble: the fit holds for every tilt and
// yaw within +-wobble radians (pointer parallax, slow drifts), so the outline never leaves the rect while they move.
export const PARALLAX_MAX = (3 * Math.PI) / 180;
export function fitView(r: Rect, pts: ArrayLike<number>, tilt = TILT, pad = 16, zHead = 0, dist?: number, wobble = PARALLAX_MAX): Cam {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    x0 = Math.min(x0, pts[i]);
    x1 = Math.max(x1, pts[i]);
    y0 = Math.min(y0, pts[i + 1]);
    y1 = Math.max(y1, pts[i + 1]);
  }
  const R = Math.max(1e-6, 0.5 * Math.hypot(x1 - x0, y1 - y0));
  const inner = { x: r.x + pad, y: r.y + pad, w: Math.max(1, r.w - 2 * pad), h: Math.max(1, r.h - 2 * pad) };
  let cam: Cam = { tx: (x0 + x1) / 2, ty: (y0 + y1) / 2, dist: R, tilt };
  const bounds = (c0: Cam) => {
    let a = Infinity, b = -Infinity, cMin = Infinity, d = -Infinity;
    const step = Math.max(2, 2 * Math.floor(pts.length / 2 / 256));
    const ws = wobble > 0 ? [-wobble, 0, wobble] : [0];
    for (const dt of ws)
      for (const dy of ws) {
        const vp = viewProj({ ...c0, tilt: c0.tilt + dt, yaw: (c0.yaw ?? 0) + dy }, r);
        for (let i = 0; i < pts.length; i += step)
          for (const z of zHead ? [0, zHead] : [0]) {
            const [px, py] = project(vp, r, pts[i], pts[i + 1], z);
            a = Math.min(a, px);
            b = Math.max(b, px);
            cMin = Math.min(cMin, py);
            d = Math.max(d, py);
          }
      }
    return { a, b, c: cMin, d };
  };
  for (let pass = 0; pass < 2; pass++) {
    let lo = 0.5 * R, hi = dist ?? 200 * R;
    for (let k = 0; k < (dist ? 0 : 40); k++) {
      const mid = Math.sqrt(lo * hi);
      const q = bounds({ ...cam, dist: mid });
      if (q.a >= inner.x && q.b <= inner.x + inner.w && q.c >= inner.y && q.d <= inner.y + inner.h) hi = mid;
      else lo = mid;
    }
    cam = { ...cam, dist: hi };
    // Centre the projection: shift the look-at point by the pixel offset, converted at the target's scale.
    const q = bounds(cam);
    const vp = viewProj(cam, r);
    const p0 = project(vp, r, cam.tx, cam.ty);
    const p1 = project(vp, r, cam.tx + 1, cam.ty);
    const p2 = project(vp, r, cam.tx, cam.ty + 1);
    const sx = p1[0] - p0[0], sy = p2[1] - p0[1];
    const ex = (q.a + q.b) / 2 - (inner.x + inner.w / 2);
    const ey = (q.c + q.d) / 2 - (inner.y + inner.h / 2);
    cam = { ...cam, tx: cam.tx + (sx ? ex / sx : 0), ty: cam.ty + (sy ? ey / sy : 0) };
  }
  return cam;
}
