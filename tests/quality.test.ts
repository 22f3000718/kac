import { describe, expect, it } from 'vitest';
import { QualityGovernor, TIERS } from '../src/app/quality';

// Drives the governor with a display refresh period and a render cost: the governor decides which callbacks render,
// and a rendered frame delays the next callback by its cost when the cost exceeds the refresh period.
let renderedFrames = 0;
function run(q: QualityGovernor, t0: number, seconds: number, period: number, cost: number): number {
  let now = t0;
  while (now < t0 + seconds * 1000) {
    const rendered = q.frame(now);
    if (rendered) renderedFrames++;
    now += rendered && cost > period ? Math.ceil(cost / period) * period : period;
  }
  return now;
}

describe('adaptive quality', () => {
  it('renders about 60 frames a second at 60, 75, 90, 120 and 145 Hz, and stays at the top tier', () => {
    for (const hz of [60, 75, 90, 120, 145]) {
      const q = new QualityGovernor();
      renderedFrames = 0;
      run(q, 0, 20, 1000 / hz, 4);
      const fps = renderedFrames / 20;
      console.log(`${hz} Hz display: ${fps.toFixed(1)} rendered frames per second`);
      expect(fps, `${hz} Hz`).toBeGreaterThan(57);
      expect(fps, `${hz} Hz`).toBeLessThan(61);
      expect(q.tier, `${hz} Hz`).toBe(0);
    }
  });

  it('steps down one tier at a time under slow frames, and never comes back within 60 s of a failure', () => {
    const q = new QualityGovernor();
    let t = run(q, 0, 3, 1000 / 60, 4);
    const changes: number[] = [];
    q.onChange = () => changes.push(t);
    t = run(q, t, 1.4, 1000 / 60, 40);
    expect(q.tier).toBe(0); // 1.4 s of slow frames is not yet sustained
    t = run(q, t, 1.0, 1000 / 60, 40);
    expect(q.tier).toBe(1);
    t = run(q, t, 2.5, 1000 / 60, 40);
    expect(q.tier).toBe(2);
    expect(TIERS[2].bloomMips).toBe(0);
    t = run(q, t, 30, 1000 / 60, 4);
    expect(q.tier).toBe(2);
    t = run(q, t, 40, 1000 / 60, 4);
    expect(q.tier).toBeLessThan(2);
  });

  it('ignores gaps from a hidden tab', () => {
    const q = new QualityGovernor();
    let t = run(q, 0, 2, 1000 / 60, 4);
    for (let i = 0; i < 5; i++) {
      t += 5000;
      t = run(q, t, 0.1, 1000 / 60, 4);
    }
    expect(q.tier).toBe(0);
  });
});
