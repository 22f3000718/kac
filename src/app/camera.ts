import { lookAt, multiply, perspective, pickPlane, type Mat4 } from '../render/gl';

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
  const eye = [c.tx, c.ty - c.dist * s, c.dist * k];
  return multiply(perspective(FOV, r.w / r.h, c.dist / 50, c.dist * 4), lookAt(eye, [c.tx, c.ty, 0], [0, k, s]));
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

const ease = (u: number) => u * u * (3 - 2 * u);

// A camera that eases between targets over `ms` (instantly under prefers-reduced-motion).
export class CameraRig {
  private from: Cam;
  private to: Cam;
  private t0 = 0;
  private ms = 0;
  constructor(c: Cam) {
    this.from = c;
    this.to = c;
  }
  get target(): Cam {
    return this.to;
  }
  set(c: Cam, ms: number, now: number, reducedMotion: boolean): void {
    this.from = this.at(now);
    this.to = c;
    this.t0 = now;
    this.ms = reducedMotion ? 0 : ms;
  }
  at(now: number): Cam {
    const u = this.ms > 0 ? Math.min(1, (now - this.t0) / this.ms) : 1;
    if (u >= 1) return this.to;
    const s = ease(u);
    const a = this.from, b = this.to;
    // Distance eases in log space so zooming feels even.
    return { tx: a.tx + s * (b.tx - a.tx), ty: a.ty + s * (b.ty - a.ty), dist: a.dist * Math.pow(b.dist / a.dist, s), tilt: a.tilt + s * (b.tilt - a.tilt) };
  }
  moving(now: number): boolean {
    return this.ms > 0 && now - this.t0 < this.ms;
  }
}
