import { describe, expect, it } from 'vitest';
import { vertexGradients } from '../src/render/vertexGradients';
import { diskMesh } from '../src/spectral/meshgen/disk';
import { boundaryVertexMask } from '../src/spectral/mesh';

// Recovered vertex gradients (area-weighted average of the P1 gradients of the triangles around a vertex), used for
// smooth shading normals.
describe('vertex gradients for shading', () => {
  it('are exact for linear fields, every mode independently', () => {
    const mesh = diskMesh(1, 8);
    const nV = mesh.vertices.length / 2;
    const fields = [
      [3, -2, 1],
      [0.5, 4, -7],
    ];
    const rows = new Float32Array(nV * 2);
    for (let v = 0; v < nV; v++) {
      const x = mesh.vertices[2 * v], y = mesh.vertices[2 * v + 1];
      fields.forEach(([a, b, c], n) => (rows[v * 2 + n] = a * x + b * y + c));
    }
    const g = vertexGradients(mesh, rows, 2);
    let worst = 0;
    for (let v = 0; v < nV; v++) {
      fields.forEach(([a, b], n) => {
        worst = Math.max(worst, Math.abs(g.gx[v * 2 + n] - a), Math.abs(g.gy[v * 2 + n] - b));
      });
    }
    console.log(`linear fields: worst gradient error ${worst.toExponential(2)}`);
    expect(worst).toBeLessThan(1e-5); // float32 rows
  });

  it('converge for u = x^2 + 2y^2 at interior vertices as the mesh is refined', () => {
    const err = (rings: number) => {
      const mesh = diskMesh(1, rings);
      const nV = mesh.vertices.length / 2;
      const rows = new Float32Array(nV);
      for (let v = 0; v < nV; v++) rows[v] = mesh.vertices[2 * v] ** 2 + 2 * mesh.vertices[2 * v + 1] ** 2;
      const g = vertexGradients(mesh, rows, 1);
      const bnd = boundaryVertexMask(mesh);
      let worst = 0;
      for (let v = 0; v < nV; v++) {
        if (bnd[v]) continue;
        const x = mesh.vertices[2 * v], y = mesh.vertices[2 * v + 1];
        worst = Math.max(worst, Math.hypot(g.gx[v] - 2 * x, g.gy[v] - 4 * y));
      }
      return worst;
    };
    const e8 = err(8), e16 = err(16), e32 = err(32);
    console.log(`quadratic field, max interior gradient error: ${e8.toExponential(2)} (8 rings), ${e16.toExponential(2)} (16), ${e32.toExponential(2)} (32)`);
    expect(e16 / e32).toBeGreaterThan(1.8);
    expect(e32).toBeLessThan(0.05);
  });
});
