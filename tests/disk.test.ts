import { describe, expect, it } from 'vitest';
import { boundaryVertexMask } from '../src/spectral/mesh';
import { diskMesh } from '../src/spectral/meshgen/disk';
import { solveDrum } from '../src/spectral/solve';
import { BESSEL_ZEROS as J, pct, relErr } from './helpers';

describe('unit disk, Dirichlet', () => {
  it('boundary vertices lie exactly on the unit circle', () => {
    const mesh = diskMesh(1, 20);
    const bnd = boundaryVertexMask(mesh);
    let count = 0;
    for (let i = 0; i < bnd.length; i++) {
      if (!bnd[i]) continue;
      count++;
      expect(Math.abs(Math.hypot(mesh.vertices[2 * i], mesh.vertices[2 * i + 1]) - 1)).toBeLessThan(1e-15);
    }
    expect(count).toBe(6 * 20);
  });

  it('lambda_1..lambda_6 within 0.5% of squared Bessel zeros, degenerate pairs split < 0.1%', () => {
    const rings = 60;
    const mesh = diskMesh(1, rings);
    const spec = solveDrum(mesh, { nev: 12 });
    expect(spec.converged).toBe(true);
    const exact = [J.j01, J.j11, J.j11, J.j21, J.j21, J.j02, J.j31, J.j31, J.j12, J.j12].map((j) => j * j);
    const labels = ['j01', 'j11', 'j11', 'j21', 'j21', 'j02', 'j31', 'j31', 'j12', 'j12'];
    const rows = exact.map((ex, k) => `${String(k + 1).padStart(2)} ${labels[k]}^2 ${ex.toFixed(6).padStart(10)}  fem ${spec.values[k].toFixed(6).padStart(10)}  err ${pct(relErr(spec.values[k], ex))}`);
    const split = (i: number) => Math.abs(spec.values[i + 1] - spec.values[i]) / spec.values[i];
    console.log(`unit disk, ${rings} rings, ${mesh.vertices.length / 2} vertices\n${rows.join('\n')}\nsplit (2,3): ${split(1).toExponential(3)}  split (4,5): ${split(3).toExponential(3)}`);
    for (let k = 0; k < 6; k++) {
      expect(Math.abs(relErr(spec.values[k], exact[k]))).toBeLessThan(0.005);
    }
    expect(split(1)).toBeLessThan(0.001);
    expect(split(3)).toBeLessThan(0.001);
  });
});
