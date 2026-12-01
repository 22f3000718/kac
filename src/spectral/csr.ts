// Square sparse matrix in compressed sparse row form, columns sorted within each row.
export interface Csr {
  readonly n: number;
  readonly rowPtr: Int32Array;
  readonly colIdx: Int32Array;
  readonly values: Float64Array;
}

export function spmv(A: Csr, x: Float64Array, y: Float64Array): void {
  const { n, rowPtr, colIdx, values } = A;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let p = rowPtr[i]; p < rowPtr[i + 1]; p++) s += values[p] * x[colIdx[p]];
    y[i] = s;
  }
}

// Duplicate (row, col) entries are summed.
export function csrFromTriplets(n: number, rows: ArrayLike<number>, cols: ArrayLike<number>, vals: ArrayLike<number>): Csr {
  const perRow: Map<number, number>[] = Array.from({ length: n }, () => new Map());
  for (let k = 0; k < rows.length; k++) {
    const r = perRow[rows[k]];
    r.set(cols[k], (r.get(cols[k]) ?? 0) + vals[k]);
  }
  const rowPtr = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) rowPtr[i + 1] = rowPtr[i] + perRow[i].size;
  const colIdx = new Int32Array(rowPtr[n]);
  const values = new Float64Array(rowPtr[n]);
  for (let i = 0; i < n; i++) {
    const entries = [...perRow[i]].sort((p, q) => p[0] - q[0]);
    let p = rowPtr[i];
    for (const [c, v] of entries) {
      colIdx[p] = c;
      values[p++] = v;
    }
  }
  return { n, rowPtr, colIdx, values };
}
