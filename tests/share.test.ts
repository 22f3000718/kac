import { describe, expect, it } from 'vitest';
import { decodeOutline, encodeOutline, SHARE_STEP } from '../src/app/share';
import { finishOutline, strokeToShape } from '../src/draw/stroke';
import { isStarShaped, kernelArea } from '../src/geom/kernel';
import { signedArea } from '../src/geom/polygon';

const ring = (n: number, r: (t: number) => number, cx = 0, cy = 0) => Float64Array.from({ length: 2 * n }, (_, k) => {
  const t = (2 * Math.PI * (k >> 1)) / n;
  return (k & 1 ? cy + Math.sin(t) * r(t) : cx + Math.cos(t) * r(t));
});

describe('share links', () => {
  it('round-trip an outline within half a quantization step, translated to its centroid', () => {
    const p = ring(97, (t) => 1 + 0.2 * Math.cos(3 * t) + 0.07 * Math.sin(5 * t), 4.2, -2.7);
    const code = encodeOutline(p);
    expect(code).toMatch(/^1\.[A-Za-z0-9_-]+$/);
    const q = decodeOutline(code)!;
    expect(q.length).toBe(p.length);
    let cx = 0, cy = 0;
    for (let i = 0; i < p.length; i += 2) {
      cx += p[i] / 97;
      cy += p[i + 1] / 97;
    }
    let worst = 0;
    for (let i = 0; i < p.length; i += 2) worst = Math.max(worst, Math.abs(q[i] - (p[i] - cx)), Math.abs(q[i + 1] - (p[i + 1] - cy)));
    console.log(`97 vertices in ${code.length} characters; worst coordinate error ${worst.toExponential(2)} (step ${SHARE_STEP})`);
    expect(worst).toBeLessThanOrEqual(SHARE_STEP / 2 + 1e-12);
    expect(code.length).toBeLessThan(600);
  });

  it('rejects malformed links instead of throwing', () => {
    for (const bad of ['', 'x', '1.', '1.AAAA', '2.' + encodeOutline(ring(12, () => 1)).slice(2), '1.////', 'é', '1.' + 'A'.repeat(20000)]) expect(decodeOutline(bad)).toBeNull();
  });

  it('a decoded outline meets the same limits as a drawn one (finishOutline)', () => {
    const tooSmall = ring(40, () => 0.2);
    const tooLarge = ring(40, () => 2.5);
    const ok = ring(60, (t) => 0.8 + 0.1 * Math.cos(2 * t));
    const crossing = Float64Array.from([0, 0, 1, 1, 1, 0, 0, 1]);
    expect(finishOutline(decodeOutline(encodeOutline(tooSmall))!)).toMatchObject({ ok: false, reason: 'too-small' });
    expect(finishOutline(decodeOutline(encodeOutline(tooLarge))!)).toMatchObject({ ok: false, reason: 'too-large' });
    expect(finishOutline(crossing)).toMatchObject({ ok: false, reason: 'self-intersecting' });
    expect(finishOutline(decodeOutline(encodeOutline(ok))!).ok).toBe(true);
  });

  it('finishOutline is the tail of strokeToShape (a drawn stroke gives the same outline either way)', () => {
    const stroke: number[] = [];
    for (let i = 0; i <= 120; i++) {
      const t = (2 * Math.PI * i) / 120;
      stroke.push(400 + 150 * (1 + 0.15 * Math.sin(3 * t)) * Math.cos(t), 300 + 120 * Math.sin(t));
    }
    const a = strokeToShape(stroke);
    expect(a.ok).toBe(true);
    if (a.ok) expect(Array.from((finishOutline(a.polygon) as { polygon: Float64Array }).polygon)).toEqual(Array.from(a.polygon));
  });
});

describe('star-shaped (polygon kernel)', () => {
  it('the kernel of a convex polygon is the polygon itself', () => {
    const hex = ring(6, () => 1);
    expect(isStarShaped(hex)).toBe(true);
    expect(kernelArea(hex)).toBeCloseTo(signedArea(hex), 10);
  });

  it('the kernel of a regular five-pointed star is the decagon its ten edge lines cut out', () => {
    const R = 1, r = 0.45;
    const star = ring(10, (t) => (Math.round(t / (Math.PI / 5)) % 2 ? r : R));
    // All ten edge lines lie at the same distance d from the centre, so the kernel is a polygon circumscribed about the
    // circle of radius d, with area d^2 sum tan(g / 2) over the angles g between consecutive edge normals. By symmetry
    // the normals sit at 36 deg +- delta around each valley direction: gaps 2 delta and 72 deg - 2 delta.
    const [ax, ay, bx, by] = [R, 0, r * Math.cos(Math.PI / 5), r * Math.sin(Math.PI / 5)];
    const d = Math.abs(ax * by - ay * bx) / Math.hypot(bx - ax, by - ay);
    let nx = by - ay, ny = -(bx - ax);
    if (nx * ax + ny * ay < 0) [nx, ny] = [-nx, -ny];
    const delta = Math.abs(Math.PI / 5 - Math.atan2(ny, nx));
    const decagon = 5 * d * d * (Math.tan(delta) + Math.tan(Math.PI / 5 - delta));
    expect(isStarShaped(star)).toBe(true);
    expect(kernelArea(star)).toBeCloseTo(decagon, 8);
  });

  it('a C shape that wraps around has an empty kernel', () => {
    // An annular sector over 300 degrees, outer radius 1, inner 0.45.
    const pts: number[] = [];
    const n = 60;
    for (let i = 0; i <= n; i++) {
      const t = (-5 * Math.PI) / 6 + ((5 * Math.PI) / 3) * (i / n);
      pts.push(Math.cos(t), Math.sin(t));
    }
    for (let i = n; i >= 0; i--) {
      const t = (-5 * Math.PI) / 6 + ((5 * Math.PI) / 3) * (i / n);
      pts.push(0.45 * Math.cos(t), 0.45 * Math.sin(t));
    }
    const c = Float64Array.from(pts);
    expect(signedArea(c)).toBeGreaterThan(0);
    expect(isStarShaped(c)).toBe(false);
    expect(kernelArea(c)).toBe(0);
  });

  it('a U shape with parallel inner walls has an empty kernel (the two walls face away from each other)', () => {
    const u = Float64Array.from([-1, 1, -1, -0.8, 1, -0.8, 1, 1, 0.4, 1, 0.4, -0.2, -0.4, -0.2, -0.4, 1]);
    expect(signedArea(u)).toBeGreaterThan(0);
    expect(isStarShaped(u)).toBe(false);
  });
});
