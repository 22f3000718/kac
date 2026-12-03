import { describe, expect, it } from 'vitest';
import { CameraRig, pick, project, tilted, topDown, viewProj, withParallax, type Rect } from '../src/app/camera';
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
