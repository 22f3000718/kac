// Frame pacing and adaptive render quality.
// Pacing: frames are rendered on a 60 Hz schedule whatever the display rate (each frame is due 1/60 s after the last
// one was due, give or take half a display period), so 120 and 144 Hz displays average 60 fps instead of 72 or 48.
// Quality: an EMA of the interval between rendered frames is compared with that schedule; sustained slowness steps the
// tier down, sustained headroom steps it back up, but never into a tier that failed in the last minute.

export const TARGET_MS = 1000 / 60;

export interface Tier {
  dpr: number; // device pixel ratio cap for the WebGL canvas
  bloomMips: number; // 0: no bloom
}

export const TIERS: Tier[] = [
  { dpr: 2, bloomMips: 5 },
  { dpr: 1.5, bloomMips: 3 },
  { dpr: 1, bloomMips: 0 },
];

const SLOW = 1.35;
const FAST = 1.15;
const DOWN_MS = 1500;
const UP_MS = 8000;
const RETRY_MS = 60_000;
const GAP_IGNORE_MS = 250;

export class QualityGovernor {
  tier = 0;
  ema = 0; // ms between rendered frames
  onChange: ((tier: number) => void) | null = null;
  private period = Infinity; // shortest callback interval seen: the display refresh period
  private lastCall = NaN;
  private lastRender = NaN;
  private due = -Infinity;
  private slowSince = NaN;
  private fastSince = NaN;
  private readonly failedAt = TIERS.map(() => -Infinity);

  // Called on every animation frame; returns whether to render this one.
  frame(now: number): boolean {
    const dt = now - this.lastCall;
    this.lastCall = now;
    if (dt > GAP_IGNORE_MS) this.lastRender = NaN;
    else if (dt >= 4) this.period = Math.min(this.period, dt);
    const tol = Number.isFinite(this.period) ? this.period / 2 : 2;
    if (now < this.due - tol) return false;
    this.due = this.due + TARGET_MS < now ? now + TARGET_MS : this.due + TARGET_MS;
    const interval = now - this.lastRender;
    this.lastRender = now;
    if (Number.isFinite(interval) && Number.isFinite(this.period)) this.judge(now, interval);
    return true;
  }

  private judge(now: number, interval: number): void {
    const cadence = Math.max(TARGET_MS, this.period);
    this.ema = this.ema === 0 ? interval : 0.9 * this.ema + 0.1 * interval;
    if (this.ema > SLOW * cadence) {
      this.fastSince = NaN;
      if (Number.isNaN(this.slowSince)) this.slowSince = now;
      if (now - this.slowSince >= DOWN_MS && this.tier < TIERS.length - 1) {
        this.failedAt[this.tier] = now;
        this.set(this.tier + 1, cadence);
      }
    } else if (this.ema < FAST * cadence) {
      this.slowSince = NaN;
      if (Number.isNaN(this.fastSince)) this.fastSince = now;
      if (now - this.fastSince >= UP_MS && this.tier > 0 && now - this.failedAt[this.tier - 1] > RETRY_MS) this.set(this.tier - 1, cadence);
    } else {
      this.slowSince = NaN;
      this.fastSince = NaN;
    }
  }

  private set(tier: number, cadence: number): void {
    this.tier = tier;
    this.ema = cadence;
    this.slowSince = NaN;
    this.fastSince = NaN;
    this.onChange?.(tier);
  }
}
