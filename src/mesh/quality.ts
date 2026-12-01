import { distanceToSegment, perimeter, signedArea } from '../geom/polygon';
import { boundaryEdges, boundaryVertexMask, meshArea, signedArea2, type Mesh } from '../spectral/mesh';
import { triAnglesFlat } from './mesher';

export interface MeshQuality {
  vertices: number;
  triangles: number;
  minAngle: number; // degrees
  angleHistogram: number[]; // smallest angle per triangle, 5-degree bins from 0 to 60
  allBoundaryTriangles: number;
  manifold: boolean; // every edge in one or two triangles, every triangle counter-clockwise with positive area
  conforming: boolean; // the mesh boundary is exactly the polygon (see checkMesh)
  detail: string;
}

// Quality and conformity of a mesh of a simple polygon. Conforming: every boundary edge of the mesh lies on one
// polygon edge, every polygon vertex is a mesh vertex, and the mesh's boundary length and area equal the polygon's.
export function checkMesh(mesh: Mesh, polygon: ArrayLike<number>): MeshQuality {
  const v = mesh.vertices;
  const t = mesh.triangles;
  const nv = v.length / 2;
  const hist = new Array(12).fill(0);
  let minAngle = Infinity;
  let manifold = true;
  const problems: string[] = [];
  for (let e = 0; e < t.length; e += 3) {
    const a = (triAnglesFlat(v, t[e], t[e + 1], t[e + 2]) * 180) / Math.PI;
    minAngle = Math.min(minAngle, a);
    hist[Math.min(11, Math.floor(a / 5))]++;
    if (!(signedArea2(v, t[e], t[e + 1], t[e + 2]) > 0)) {
      manifold = false;
      problems.push(`triangle ${e / 3} is not counter-clockwise`);
    }
  }
  const use = new Map<number, number>();
  for (let e = 0; e < t.length; e += 3) {
    for (let k = 0; k < 3; k++) {
      const a = t[e + k];
      const b = t[e + ((k + 1) % 3)];
      const key = a < b ? a * nv + b : b * nv + a;
      use.set(key, (use.get(key) ?? 0) + 1);
    }
  }
  for (const c of use.values()) if (c > 2) manifold = false;
  if (!manifold && !problems.length) problems.push('an edge is shared by more than two triangles');

  const bnd = boundaryVertexMask(mesh);
  let allB = 0;
  for (let e = 0; e < t.length; e += 3) if (bnd[t[e]] && bnd[t[e + 1]] && bnd[t[e + 2]]) allB++;

  const np = polygon.length >> 1;
  let scale = 0;
  for (let i = 0; i < polygon.length; i++) scale = Math.max(scale, Math.abs(polygon[i]));
  const tol = 1e-9 * Math.max(1, scale);
  let conforming = true;
  const be = boundaryEdges(mesh);
  let blen = 0;
  for (let i = 0; i < be.length; i += 2) {
    const [a, b] = [be[i], be[i + 1]];
    blen += Math.hypot(v[2 * b] - v[2 * a], v[2 * b + 1] - v[2 * a + 1]);
    let onEdge = false;
    for (let k = 0; k < np && !onEdge; k++) {
      const j = (k + 1) % np;
      const [px, py, qx, qy] = [polygon[2 * k], polygon[2 * k + 1], polygon[2 * j], polygon[2 * j + 1]];
      onEdge = distanceToSegment(v[2 * a], v[2 * a + 1], px, py, qx, qy) <= tol && distanceToSegment(v[2 * b], v[2 * b + 1], px, py, qx, qy) <= tol;
    }
    if (!onEdge) {
      conforming = false;
      problems.push(`boundary edge (${v[2 * a].toFixed(4)}, ${v[2 * a + 1].toFixed(4)})-(${v[2 * b].toFixed(4)}, ${v[2 * b + 1].toFixed(4)}) is not on the polygon`);
      break;
    }
  }
  for (let k = 0; k < np; k++) {
    let found = false;
    for (let i = 0; i < nv && !found; i++) found = Math.abs(v[2 * i] - polygon[2 * k]) <= tol && Math.abs(v[2 * i + 1] - polygon[2 * k + 1]) <= tol;
    if (!found) {
      conforming = false;
      problems.push(`polygon vertex ${k} is not a mesh vertex`);
      break;
    }
  }
  const P = perimeter(polygon);
  const A = signedArea(polygon);
  if (Math.abs(blen - P) > 1e-9 * P) {
    conforming = false;
    problems.push(`boundary length ${blen} vs perimeter ${P}`);
  }
  if (Math.abs(meshArea(mesh) - A) > 1e-9 * A) {
    conforming = false;
    problems.push(`mesh area ${meshArea(mesh)} vs polygon area ${A}`);
  }
  return { vertices: nv, triangles: t.length / 3, minAngle, angleHistogram: hist, allBoundaryTriangles: allB, manifold, conforming, detail: problems.join('; ') };
}
