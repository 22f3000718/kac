import { describe, expect, it } from 'vitest';
import { p1ZeroSet } from '../src/geom/nodal';
import { rectangleMesh } from '../src/spectral/meshgen/rectangle';

function lengthOf(seg: Float64Array): number {
  let s = 0;
  for (let i = 0; i < seg.length; i += 4) s += Math.hypot(seg[i + 2] - seg[i], seg[i + 3] - seg[i + 1]);
  return s;
}

describe('zero set of a P1 function', () => {
  it('a linear function: the segments lie on its zero line and add up to the line length inside the square', () => {
    const mesh = rectangleMesh(1, 1, 10, 10);
    const v = mesh.vertices;
    const f = (x: number, y: number) => x - 0.3 + 0.2 * y; // zero line from (0.3, 0) to (0.1, 1)
    const vals = Float64Array.from({ length: v.length / 2 }, (_, i) => f(v[2 * i], v[2 * i + 1]));
    const seg = p1ZeroSet(mesh, vals);
    for (let i = 0; i < seg.length; i += 2) expect(Math.abs(f(seg[i], seg[i + 1]))).toBeLessThan(1e-14);
    expect(lengthOf(seg)).toBeCloseTo(Math.hypot(0.2, 1), 12);
  });

  it('zeros on vertices: a function vanishing on the boundary yields the boundary edges; all-zero corner triangles are skipped', () => {
    const mesh = rectangleMesh(1, 1, 8, 8);
    const v = mesh.vertices;
    const vals = Float64Array.from({ length: v.length / 2 }, (_, i) => Math.sin(Math.PI * v[2 * i]) * Math.sin(Math.PI * v[2 * i + 1]));
    // Round the boundary values to exact zeros, as the solver stores them.
    for (let i = 0; i < vals.length; i++) if (Math.abs(vals[i]) < 1e-12) vals[i] = 0;
    // A corner triangle with three boundary vertices vanishes identically and is skipped: it loses its two
    // boundary edges (2h) and its neighbour contributes the diagonal (h sqrt 2) whose ends are both zero.
    const t = mesh.triangles;
    let corners = 0;
    for (let e = 0; e < t.length; e += 3) if (vals[t[e]] === 0 && vals[t[e + 1]] === 0 && vals[t[e + 2]] === 0) corners++;
    const h = 1 / 8;
    expect(corners).toBe(2);
    expect(lengthOf(p1ZeroSet(mesh, vals))).toBeCloseTo(4 - corners * 2 * h + corners * h * Math.SQRT2, 12);
  });

  it('a line through mesh vertices, with sign change across it, is found once per triangle side', () => {
    const mesh = rectangleMesh(1, 1, 8, 8);
    const v = mesh.vertices;
    const vals = Float64Array.from({ length: v.length / 2 }, (_, i) => v[2 * i] - 0.5); // x = 0.5 is a grid line
    const seg = p1ZeroSet(mesh, vals);
    for (let i = 0; i < seg.length; i += 2) expect(Math.abs(seg[i] - 0.5)).toBeLessThan(1e-15);
    // Each grid edge on x = 0.5 is shared by two triangles, so the line is reported twice.
    expect(lengthOf(seg)).toBeCloseTo(2, 12);
  });
});
