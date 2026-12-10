import { describe, expect, it } from 'vitest';
import { CameraRig, fitView, pick, project, tilted, topDown, viewProj, withParallax, type Rect } from '../src/app/camera';
import { eyeOf } from '../src/render/drumRenderer';

const rect: Rect = { x: 0, y: 0, w: 1200, h: 800 };
const PX = 180;

describe('camera', () => {
  it('top-down maps world (px, -py) / scale to the pixel (px, py), and picking inverts it', () => {
    const vp = viewProj(topDown(rect, PX), rect);
    for (const [px, py] of [
      [0, 0],
      [600, 400],
      [1133, 77],
    ]) {
      const [x, y] = project(vp, rect, px / PX, -py / PX);
      expect(Math.abs(x - px) + Math.abs(y - py)).toBeLessThan(1e-3);
      const w = pick(vp, rect, px, py)!;
      expect(Math.abs(w[0] - px / PX) + Math.abs(w[1] + py / PX)).toBeLessThan(1e-6);
    }
  });

  it('eyeOf recovers the eye of a tilted, yawed camera', () => {
    const c = { ...tilted(rect, 1, -2, 0.8), yaw: 0.3 };
    const s = Math.sin(c.tilt), k = Math.cos(c.tilt);
    const eye = [c.tx + c.dist * s * Math.sin(0.3), c.ty - c.dist * s * Math.cos(0.3), c.dist * k];
    const e = eyeOf(viewProj(c, rect));
    for (let i = 0; i < 3; i++) expect(Math.abs(e[i] - eye[i])).toBeLessThan(1e-4 * c.dist);
  });

  it('picking stays exact under yaw and tilt (taps hit what is drawn)', () => {
    const vp = viewProj({ ...tilted(rect, 0.5, -1, 1), yaw: 0.05 }, rect);
    const [x, y] = project(vp, rect, 0.7, -1.2);
    const w = pick(vp, rect, x, y)!;
    expect(Math.hypot(w[0] - 0.7, w[1] + 1.2)).toBeLessThan(1e-6);
  });

  it('parallax leaves a top-down camera untouched', () => {
    const c = topDown(rect, PX);
    expect(withParallax(c, { yaw: 0.05, pitch: 0.05 })).toBe(c);
    const t = tilted(rect, 0, 0, 1);
    expect(withParallax(t, { yaw: 0.05, pitch: -0.05 }).yaw).toBeCloseTo(0.05, 12);
  });

  it('the spring rig settles on its target exactly, and jumps under reduced motion', () => {
    const flat = topDown(rect, PX);
    const rig = new CameraRig(flat);
    rig.set(tilted(rect, 3, -2, 1), 1100, 0, false);
    expect(rig.moving(16)).toBe(true);
    let now = 16;
    let maxTilt = 0;
    while (rig.moving(now) && now < 5000) {
      maxTilt = Math.max(maxTilt, rig.at(now).tilt);
      now += 16;
    }
    expect(now).toBeLessThan(2500);
    expect(maxTilt).toBeLessThanOrEqual(tilted(rect, 3, -2, 1).tilt + 1e-12); // critically damped: no overshoot
    rig.set(flat, 350, now, false);
    while (rig.moving(now)) now += 16;
    expect(rig.at(now)).toBe(flat);
    rig.set(tilted(rect, 0, 0, 1), 1100, now, true);
    expect(rig.moving(now)).toBe(false);
  });
});

describe('fitView', () => {
  it('fits an outline inside the rect with its padding, centred', () => {
    const r = { x: 600, y: 0, w: 600, h: 500 };
    const pts: number[] = [];
    for (let i = 0; i < 64; i++) pts.push(3 + 2 * Math.cos((2 * Math.PI * i) / 64), -1 + 0.8 * Math.sin((2 * Math.PI * i) / 64));
    const vp = viewProj(fitView(r, pts, 0.85, 24, 0.3), r);
    let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      const [x, y] = project(vp, r, pts[i], pts[i + 1]);
      a = Math.min(a, x); b = Math.max(b, x); c = Math.min(c, y); d = Math.max(d, y);
    }
    expect(a).toBeGreaterThanOrEqual(r.x + 24 - 0.5);
    expect(b).toBeLessThanOrEqual(r.x + r.w - 24 + 0.5);
    expect(c).toBeGreaterThanOrEqual(r.y + 24 - 0.5);
    expect(d).toBeLessThanOrEqual(r.y + r.h - 24 + 0.5);
    expect(Math.abs((a + b) / 2 - (r.x + r.w / 2))).toBeLessThan(4);
    expect(Math.max(b - a - (r.w - 48), d - c - (r.h - 48))).toBeGreaterThan(-60); // it fills the rect in one direction
  });

  it('keeps the outline inside the rect under parallax of up to +-3 degrees in tilt and yaw', () => {
    const r = { x: 0, y: 150, w: 900, h: 500 };
    const pts: number[] = [];
    for (let i = 0; i < 64; i++) pts.push(2 * Math.cos((2 * Math.PI * i) / 64), 1.4 * Math.sin((2 * Math.PI * i) / 64));
    const cam = fitView(r, pts, 0.85, 20, 0.3);
    for (const dt of [-1, -0.5, 0, 0.5, 1])
      for (const dy of [-1, 0, 1]) {
        const vp = viewProj(withParallax(cam, { pitch: (dt * 3 * Math.PI) / 180, yaw: (dy * 3 * Math.PI) / 180 }), r);
        for (let i = 0; i < pts.length; i += 2) {
          const [x, y] = project(vp, r, pts[i], pts[i + 1]);
          expect(x).toBeGreaterThanOrEqual(r.x + 20 - 0.5);
          expect(x).toBeLessThanOrEqual(r.x + r.w - 20 + 0.5);
          expect(y).toBeGreaterThanOrEqual(r.y + 20 - 0.5);
          expect(y).toBeLessThanOrEqual(r.y + r.h - 20 + 0.5);
        }
      }
  });
});
