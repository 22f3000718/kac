import { describe, expect, it } from 'vitest';
import { modeTexel, packModes, PACK_WIDTH, unpackModes } from '../src/render/modePack';
import { mulberry32 } from '../src/spectral/rng';

function randomRows(nV: number, nM: number, seed: number): Float32Array {
  const rnd = mulberry32(seed);
  // Include awkward values: subnormals, signed zeros, extremes.
  const special = [0, -0, 1e-40, -1e-40, 3.4e38, -3.4e38, 1, -1];
  return Float32Array.from({ length: nV * nM }, (_, i) => (i < special.length ? special[i] : (rnd() - 0.5) * 2 ** Math.floor(40 * rnd() - 20)));
}

describe('mode texture packing (RGBA32F)', () => {
  it('round-trips bit-exactly, every phi_n(v) has its own texel channel, unused channels are zero', () => {
    for (const [nV, nM] of [
      [3025, 40],
      [3001, 37],
      [17, 1],
      [1, 4],
      [5000, 64],
    ]) {
      const rows = randomRows(nV, nM, nV + nM);
      const pack = packModes(rows, nV, nM);
      expect(pack.width).toBe(PACK_WIDTH);
      expect(pack.texelsPerVertex).toBe(Math.ceil(nM / 4));
      expect(pack.data.length).toBe(pack.width * pack.height * 4);
      const back = unpackModes(pack);
      expect(new Uint32Array(back.buffer)).toEqual(new Uint32Array(rows.buffer));
      const used = new Uint8Array(pack.data.length);
      for (let v = 0; v < nV; v++) {
        for (let n = 0; n < nM; n++) {
          const [x, y, c] = modeTexel(pack, v, n);
          expect(x).toBeLessThan(pack.width);
          expect(y).toBeLessThan(pack.height);
          const i = 4 * (y * pack.width + x) + c;
          expect(used[i]).toBe(0);
          used[i] = 1;
          expect(Object.is(pack.data[i], rows[v * nM + n])).toBe(true);
        }
      }
      for (let i = 0; i < used.length; i++) if (!used[i]) expect(pack.data[i]).toBe(0);
    }
  });

  it('a vertex never straddles two texture rows, so the shader fetches texels base + (g, 0)', () => {
    const pack = packModes(new Float32Array(3001 * 37), 3001, 37);
    for (let v = 0; v < 3001; v++) {
      const [x0, y0] = modeTexel(pack, v, 0);
      const [x1, y1] = modeTexel(pack, v, 36);
      expect(y1).toBe(y0);
      expect(x1 - x0).toBe(pack.texelsPerVertex - 1);
    }
  });

  it('capacity: 2048 x 2048 texels hold 419k vertices at 40 modes; beyond the texture limit it throws', () => {
    expect(Math.floor(PACK_WIDTH / 10) * PACK_WIDTH).toBe(417_792);
    // Same rule with a 64 x 64 texture: 6 vertices per row, 64 rows.
    expect(() => packModes(new Float32Array(384 * 40), 384, 40, 64)).not.toThrow();
    expect(() => packModes(new Float32Array(385 * 40), 385, 40, 64)).toThrow(/texture/);
  });
});
