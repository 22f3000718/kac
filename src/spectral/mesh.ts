export interface Mesh {
  readonly vertices: Float64Array; // x0, y0, x1, y1, ...
  readonly triangles: Int32Array; // counter-clockwise vertex triples
}

export function vertexCount(mesh: Mesh): number {
  return mesh.vertices.length / 2;
}

export function signedArea2(v: Float64Array, a: number, b: number, c: number): number {
  return (v[2 * b] - v[2 * a]) * (v[2 * c + 1] - v[2 * a + 1]) - (v[2 * c] - v[2 * a]) * (v[2 * b + 1] - v[2 * a + 1]);
}

export function meshArea(mesh: Mesh): number {
  const t = mesh.triangles;
  let s = 0;
  for (let e = 0; e < t.length; e += 3) s += signedArea2(mesh.vertices, t[e], t[e + 1], t[e + 2]);
  return s / 2;
}

// Reorders each triangle to counter-clockwise; throws on a degenerate triangle.
export function orientCCW(vertices: Float64Array, triangles: Int32Array): void {
  for (let e = 0; e < triangles.length; e += 3) {
    const a2 = signedArea2(vertices, triangles[e], triangles[e + 1], triangles[e + 2]);
    if (a2 === 0 || !Number.isFinite(a2)) throw new Error(`degenerate triangle ${e / 3}`);
    if (a2 < 0) {
      const t = triangles[e + 1];
      triangles[e + 1] = triangles[e + 2];
      triangles[e + 2] = t;
    }
  }
}

// Edges used by exactly one triangle, as [a0, b0, a1, b1, ...] in the direction of their triangle (counter-clockwise
// around the domain).
export function boundaryEdges(mesh: Mesh): Int32Array {
  const nv = vertexCount(mesh);
  const t = mesh.triangles;
  const seen = new Map<number, number>();
  for (let e = 0; e < t.length; e += 3) {
    for (let k = 0; k < 3; k++) {
      const a = t[e + k];
      const b = t[e + ((k + 1) % 3)];
      const key = a < b ? a * nv + b : b * nv + a;
      seen.set(key, seen.has(key) ? -1 : a * nv + b);
    }
  }
  const out: number[] = [];
  for (const d of seen.values()) if (d >= 0) out.push(Math.floor(d / nv), d % nv);
  return Int32Array.from(out);
}

// 1 for vertices on an edge used by exactly one triangle.
export function boundaryVertexMask(mesh: Mesh): Uint8Array {
  const mask = new Uint8Array(vertexCount(mesh));
  for (const v of boundaryEdges(mesh)) mask[v] = 1;
  return mask;
}
