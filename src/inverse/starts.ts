// Every corner moved by 3 to 5% of its mean adjacent edge length, in a random direction.
export function jitterPolygon(P: ArrayLike<number>, rnd: () => number): number[] {
  const n = P.length / 2;
  const out = Array.from(P);
  for (let j = 0; j < n; j++) {
    const a = (j + 1) % n;
    const b = (j + n - 1) % n;
    const la = Math.hypot(P[2 * a] - P[2 * j], P[2 * a + 1] - P[2 * j + 1]);
    const lb = Math.hypot(P[2 * b] - P[2 * j], P[2 * b + 1] - P[2 * j + 1]);
    const amp = (0.03 + 0.02 * rnd()) * 0.5 * (la + lb);
    const th = 2 * Math.PI * rnd();
    out[2 * j] += amp * Math.cos(th);
    out[2 * j + 1] += amp * Math.sin(th);
  }
  return out;
}
