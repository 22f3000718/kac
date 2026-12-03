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
