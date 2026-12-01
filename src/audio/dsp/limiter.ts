export interface BusOptions {
  gain?: number;
  threshold?: number; // compressor threshold (linear)
  knee?: number; // soft clipper is the identity below this level
  ceiling?: number; // soft clipper output never reaches this level
  attackMs?: number;
  releaseMs?: number;
}

// Identity for |u| <= knee, then knee + (ceiling - knee) tanh((|u| - knee) / (ceiling - knee)):
// continuous slope 1 at the knee, |output| < ceiling for every input.
export function softClip(u: number, knee: number, ceiling: number): number {
  const a = Math.abs(u);
  if (a <= knee) return u;
  const r = ceiling - knee;
  const y = knee + r * Math.tanh((a - knee) / r);
  return u < 0 ? -y : y;
}

// Master gain, then a peak compressor (smooth gain, so no clicks) and a soft clipper that enforces the ceiling.
export class MasterBus {
  gain: number;
  private readonly threshold: number;
  private readonly knee: number;
  private readonly ceiling: number;
  private readonly aAttack: number;
  private readonly aRelease: number;
  private env = 0;

  constructor(sampleRate: number, opts: BusOptions = {}) {
    this.gain = opts.gain ?? 0.5;
    this.threshold = opts.threshold ?? 0.6;
    this.knee = opts.knee ?? 0.8;
    this.ceiling = opts.ceiling ?? 0.95;
    this.aAttack = 1 - Math.exp(-1 / (((opts.attackMs ?? 1) / 1000) * sampleRate));
    this.aRelease = 1 - Math.exp(-1 / (((opts.releaseMs ?? 150) / 1000) * sampleRate));
  }

  process(buf: Float32Array | Float64Array): void {
    const { threshold, knee, ceiling, aAttack, aRelease } = this;
    let env = this.env;
    for (let i = 0; i < buf.length; i++) {
      const x = buf[i] * this.gain;
      const ax = Math.abs(x);
      env += (ax > env ? aAttack : aRelease) * (ax - env);
      const g = env > threshold ? threshold / env : 1;
      buf[i] = softClip(x * g, knee, ceiling);
    }
    this.env = env;
  }
}
