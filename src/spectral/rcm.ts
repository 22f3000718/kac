import type { Csr } from './csr';

// Reverse Cuthill-McKee ordering of a structurally symmetric matrix. Returns perm with perm[new] = old.
export function rcmOrder(A: Csr): Int32Array {
  const { n, rowPtr, colIdx } = A;
  const degree = new Int32Array(n);
  for (let i = 0; i < n; i++) degree[i] = rowPtr[i + 1] - rowPtr[i];
  const placed = new Uint8Array(n);
  const order = new Int32Array(n);
  let filled = 0;

  const stamp = new Int32Array(n);
  let curStamp = 0;
  const queue = new Int32Array(n);
  // Breadth-first level structure from root over unplaced vertices: returns [eccentricity, last level start, end].
  const levels = (root: number): [number, number, number] => {
    curStamp++;
    let head = 0;
    let tail = 0;
    queue[tail++] = root;
    stamp[root] = curStamp;
    let depth = 0;
    let levelStart = 0;
    let levelEnd = 1;
    while (head < tail) {
      const lvStart = head;
      const lvEnd = tail;
      for (; head < lvEnd; head++) {
        const u = queue[head];
        for (let p = rowPtr[u]; p < rowPtr[u + 1]; p++) {
          const w = colIdx[p];
          if (placed[w] || stamp[w] === curStamp) continue;
          stamp[w] = curStamp;
          queue[tail++] = w;
        }
      }
      levelStart = lvStart;
      levelEnd = lvEnd;
      if (tail > lvEnd) depth++;
    }
    return [depth, levelStart, levelEnd];
  };

  for (let seed = 0; seed < n; seed++) {
    if (placed[seed]) continue;
    // Pseudo-peripheral root (George and Liu 1979).
    let root = seed;
    let [ecc, ls, le] = levels(root);
    for (let iter = 0; iter < 20; iter++) {
      let best = queue[ls];
      for (let q = ls + 1; q < le; q++) if (degree[queue[q]] < degree[best]) best = queue[q];
      const [e2, ls2, le2] = levels(best);
      if (e2 <= ecc) break;
      root = best;
      ecc = e2;
      ls = ls2;
      le = le2;
    }

    const start = filled;
    order[filled++] = root;
    placed[root] = 1;
    for (let head = start; head < filled; head++) {
      const u = order[head];
      const first = filled;
      for (let p = rowPtr[u]; p < rowPtr[u + 1]; p++) {
        const w = colIdx[p];
        if (placed[w]) continue;
        placed[w] = 1;
        order[filled++] = w;
      }
      // Insertion sort of the new neighbours by increasing degree.
      for (let a = first + 1; a < filled; a++) {
        const w = order[a];
        let b = a - 1;
        while (b >= first && degree[order[b]] > degree[w]) {
          order[b + 1] = order[b];
          b--;
        }
        order[b + 1] = w;
      }
    }
  }
  return order.reverse();
}

// Number of stored entries of the lower envelope (diagonal included) under the ordering perm.
export function envelopeSize(A: Csr, perm: Int32Array): number {
  const inv = new Int32Array(A.n);
  for (let i = 0; i < A.n; i++) inv[perm[i]] = i;
  let total = 0;
  for (let i = 0; i < A.n; i++) {
    const old = perm[i];
    let f = i;
    for (let p = A.rowPtr[old]; p < A.rowPtr[old + 1]; p++) f = Math.min(f, inv[A.colIdx[p]]);
    total += i - f + 1;
  }
  return total;
}
