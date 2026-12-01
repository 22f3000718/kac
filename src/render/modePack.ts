// Eigenvectors in an RGBA32F texture. Vertex v owns G = ceil(nModes / 4) consecutive texels in one row;
// texel g holds phi_{4g..4g+3}(v). With W = 2048 (the WebGL2 minimum for MAX_TEXTURE_SIZE), floor(W / G)
// vertices fit per row and up to W rows: 417,792 vertices at 40 modes, far above the ~3k live-play cap.
export const PACK_WIDTH = 2048;

export interface ModePack {
  data: Float32Array;
  width: number;
  height: number;
  texelsPerVertex: number;
  verticesPerRow: number;
  nModes: number;
  nVertices: number;
}

// rows[v * nModes + n] = phi_n(v), as in DrumData.
export function packModes(rows: Float32Array, nVertices: number, nModes: number, maxSize = PACK_WIDTH): ModePack {
  const texelsPerVertex = Math.ceil(nModes / 4);
  const width = maxSize;
  const verticesPerRow = Math.floor(width / texelsPerVertex);
  const height = Math.max(1, Math.ceil(nVertices / verticesPerRow));
  if (verticesPerRow < 1 || height > maxSize) {
    throw new Error(`mode texture would need ${height} rows of ${width} texels (limit ${maxSize}): reduce the vertex count or the number of modes`);
  }
  const data = new Float32Array(width * height * 4);
  for (let v = 0; v < nVertices; v++) {
    const base = 4 * ((Math.floor(v / verticesPerRow) * width) + (v % verticesPerRow) * texelsPerVertex);
    data.set(rows.subarray(v * nModes, (v + 1) * nModes), base);
  }
  return { data, width, height, texelsPerVertex, verticesPerRow, nModes, nVertices };
}

// Texel (x, y) and channel of phi_n(v). The vertex shader computes the same address from gl_VertexID.
export function modeTexel(p: ModePack, v: number, n: number): [number, number, number] {
  return [(v % p.verticesPerRow) * p.texelsPerVertex + (n >> 2), Math.floor(v / p.verticesPerRow), n & 3];
}

export function unpackModes(p: ModePack): Float32Array {
  const rows = new Float32Array(p.nVertices * p.nModes);
  for (let v = 0; v < p.nVertices; v++) {
    for (let n = 0; n < p.nModes; n++) {
      const [x, y, c] = modeTexel(p, v, n);
      rows[v * p.nModes + n] = p.data[4 * (y * p.width + x) + c];
    }
  }
  return rows;
}
