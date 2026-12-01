import { orientCCW, type Mesh } from '../mesh';

// Concentric rings: ring k (1..rings) has 6k vertices at radius R k / rings, so the outer ring lies
// exactly on the circle. Neighbouring rings are stitched by merging their vertices in angular order.
export function diskMesh(radius: number, rings: number): Mesh {
  const nv = 1 + 3 * rings * (rings + 1);
  const vertices = new Float64Array(2 * nv);
  const ringStart = (k: number) => (k === 0 ? 0 : 1 + 3 * k * (k - 1));
  for (let k = 1; k <= rings; k++) {
    const r = (radius * k) / rings;
    const m = 6 * k;
    for (let j = 0; j < m; j++) {
      const th = (2 * Math.PI * j) / m;
      const v = ringStart(k) + j;
      vertices[2 * v] = r * Math.cos(th);
      vertices[2 * v + 1] = r * Math.sin(th);
    }
  }
  const tris: number[] = [];
  for (let j = 0; j < 6; j++) tris.push(0, 1 + j, 1 + ((j + 1) % 6));
  for (let k = 2; k <= rings; k++) {
    const nA = 6 * (k - 1);
    const nB = 6 * k;
    const a0 = ringStart(k - 1);
    const b0 = ringStart(k);
    let i = 0;
    let j = 0;
    while (i < nA || j < nB) {
      // Advance the ring whose next vertex has the smaller angle: (i+1)/nA < (j+1)/nB, exact in integers.
      const inner = j === nB || (i < nA && (i + 1) * nB < (j + 1) * nA);
      if (inner) {
        tris.push(a0 + i, b0 + (j % nB), a0 + ((i + 1) % nA));
        i++;
      } else {
        tris.push(a0 + (i % nA), b0 + j, b0 + ((j + 1) % nB));
        j++;
      }
    }
  }
  const triangles = Int32Array.from(tris);
  orientCCW(vertices, triangles);
  return { vertices, triangles };
}
