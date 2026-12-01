import type { Mesh } from '../mesh';

// [0,a] x [0,b], nx by ny cells, each split along its (0,0)-(1,1) diagonal.
export function rectangleMesh(a: number, b: number, nx: number, ny: number): Mesh {
  const vertices = new Float64Array(2 * (nx + 1) * (ny + 1));
  for (let j = 0; j <= ny; j++) {
    for (let i = 0; i <= nx; i++) {
      const v = j * (nx + 1) + i;
      vertices[2 * v] = (a * i) / nx;
      vertices[2 * v + 1] = (b * j) / ny;
    }
  }
  const triangles = new Int32Array(6 * nx * ny);
  let t = 0;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const v00 = j * (nx + 1) + i;
      const v10 = v00 + 1;
      const v01 = v00 + nx + 1;
      const v11 = v01 + 1;
      triangles.set([v00, v10, v11, v00, v11, v01], t);
      t += 6;
    }
  }
  return { vertices, triangles };
}
