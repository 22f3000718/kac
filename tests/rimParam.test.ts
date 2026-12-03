import { describe, expect, it } from 'vitest';
import { rimParameter } from '../src/render/rimParam';
import { rectangleMesh } from '../src/spectral/meshgen/rectangle';
import { boundaryEdges } from '../src/spectral/mesh';

describe('rim arc-length parameter', () => {
  it('runs 0 -> 1 once around the boundary, contiguous, starting at the vertex nearest the origin', () => {
    const mesh = rectangleMesh(2, 1, 8, 4);
    const edges = boundaryEdges(mesh);
    const s = rimParameter(mesh.vertices, edges, 2.1, 1.05);
    const m = edges.length / 2;
    const spans = Array.from({ length: m }, (_, i) => [s[2 * i], s[2 * i + 1], i] as const).sort((a, b) => a[0] - b[0]);
    expect(spans[0][0]).toBe(0);
    expect(spans.at(-1)![1]).toBeCloseTo(1, 6);
    for (let k = 1; k < m; k++) {
      expect(Math.abs(spans[k][0] - spans[k - 1][1])).toBeLessThan(1e-6);
      // consecutive in the loop: this edge starts where the previous one ended
      expect(edges[2 * spans[k][2]]).toBe(edges[2 * spans[k - 1][2] + 1]);
    }
    const first = edges[2 * spans[0][2]];
    expect([mesh.vertices[2 * first], mesh.vertices[2 * first + 1]]).toEqual([2, 1]);
    // arc length: each span equals edge length / perimeter (6)
    for (const [a, b, i] of spans) {
      const L = Math.hypot(mesh.vertices[2 * edges[2 * i + 1]] - mesh.vertices[2 * edges[2 * i]], mesh.vertices[2 * edges[2 * i + 1] + 1] - mesh.vertices[2 * edges[2 * i] + 1]);
      expect(b - a).toBeCloseTo(L / 6, 6);
    }
  });
});
