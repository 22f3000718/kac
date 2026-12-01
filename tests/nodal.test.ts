import { describe, expect, it } from 'vitest';
import { p1ZeroSet } from '../src/geom/nodal';
import { boundaryEdges, boundaryVertexMask } from '../src/spectral/mesh';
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

  it('with the boundary mask, Dirichlet zeros are dropped and nodal lines still run to the rim', () => {
    const mesh = rectangleMesh(1, 1, 8, 8);
    const v = mesh.vertices;
    const bnd = boundaryVertexMask(mesh);
    // Mode (2,1): sin(2 pi x) sin(pi y), nodal line x = 0.5 from rim to rim, through grid vertices.
    const vals = Float64Array.from({ length: v.length / 2 }, (_, i) => (bnd[i] ? 0 : Math.sin(2 * Math.PI * v[2 * i]) * Math.sin(Math.PI * v[2 * i + 1])));
    for (let i = 0; i < vals.length; i++) if (Math.abs(vals[i]) < 1e-12) vals[i] = 0;
    const seg = p1ZeroSet(mesh, vals, bnd);
    const all = p1ZeroSet(mesh, vals);
    const onRim = (x: number, y: number) => x === 0 || x === 1 || y === 0 || y === 1;
    const h = 1 / 8;
    let ys = [1, 0];
    for (let i = 0; i < seg.length; i += 4) {
      expect(onRim(seg[i], seg[i + 1]) && onRim(seg[i + 2], seg[i + 3])).toBe(false);
      for (const k of [0, 2]) expect(Math.abs(seg[i + k] - 0.5)).toBeLessThanOrEqual(h);
      ys = [Math.min(ys[0], seg[i + 1], seg[i + 3]), Math.max(ys[1], seg[i + 1], seg[i + 3])];
    }
    // The line reaches the rim at both ends. Near each end one mesh diagonal joins a boundary vertex to the zero vertex
    // on x = 0.5; the P1 interpolant vanishes along it, so it is part of the discrete zero set.
    expect(ys).toEqual([0, 1]);
    // Without the mask the boundary is in the zero set too (perimeter 4, less the two all-zero corner triangles'
    // edges plus their diagonals, as in the test above).
    expect(lengthOf(all) - lengthOf(seg)).toBeGreaterThan(3.5);
  });

  it('boundary edges of a rectangle mesh trace its perimeter counter-clockwise', () => {
    const mesh = rectangleMesh(1.5, 1, 12, 8);
    const be = boundaryEdges(mesh);
    const v = mesh.vertices;
    let len = 0;
    let turn = 0;
    for (let i = 0; i < be.length; i += 2) {
      const [a, b] = [be[i], be[i + 1]];
      len += Math.hypot(v[2 * b] - v[2 * a], v[2 * b + 1] - v[2 * a + 1]);
      turn += v[2 * a] * v[2 * b + 1] - v[2 * b] * v[2 * a + 1]; // shoelace: twice the enclosed area if CCW
    }
    expect(be.length / 2).toBe(2 * (12 + 8));
    expect(len).toBeCloseTo(5, 12);
    expect(turn / 2).toBeCloseTo(1.5, 12);
  });
});
