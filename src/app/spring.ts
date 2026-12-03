// Damped springs on the render clock: x'' = -w^2 (x - target) - 2 zeta w x'. Each step uses the exact solution,
// so the result does not depend on the frame rate.

export interface SpringState {
  x: number;
  v: number;
}

export function springStep(s: SpringState, target: number, omega: number, zeta: number, dt: number): void {
  const x0 = s.x - target;
  const v0 = s.v;
  if (dt <= 0) return;
  if (Math.abs(zeta - 1) < 1e-9) {
    const e = Math.exp(-omega * dt);
    const b = v0 + omega * x0;
    s.x = target + (x0 + b * dt) * e;
    s.v = (b - omega * (x0 + b * dt)) * e;
  } else if (zeta < 1) {
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    const a = zeta * omega;
    const e = Math.exp(-a * dt);
    const c = Math.cos(wd * dt), sn = Math.sin(wd * dt);
    const B = (v0 + a * x0) / wd;
    s.x = target + e * (x0 * c + B * sn);
    s.v = e * ((B * wd - a * x0) * c - (x0 * wd + a * B) * sn);
  } else {
    const r = omega * Math.sqrt(zeta * zeta - 1);
    const r1 = -zeta * omega + r, r2 = -zeta * omega - r;
    const c2 = (v0 - r1 * x0) / (r2 - r1);
    const c1 = x0 - c2;
    const e1 = Math.exp(r1 * dt), e2 = Math.exp(r2 * dt);
    s.x = target + c1 * e1 + c2 * e2;
    s.v = c1 * r1 * e1 + c2 * r2 * e2;
  }
}

export interface SpringPreset {
  omega: number;
  zeta: number;
  settleMs: number; // to within 1% from rest
}

// Critically damped: (1 + wt) e^(-wt) < 0.01 at wt = 6.64.
const critical = (settleMs: number): SpringPreset => ({ omega: 6.64 / (settleMs / 1000), zeta: 1, settleMs });

export const SPRINGS = {
  snappy: critical(240),
  gentle: critical(480),
  camera: critical(1100),
  flatten: critical(350),
} satisfies Record<string, SpringPreset>;
