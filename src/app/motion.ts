import { animate } from 'motion/mini';

// Motion tokens: one place for durations and springs. DOM animation goes through motion (transform and opacity only);
// WebGL choreography uses the same tokens on the render clock (spring.ts, tween below).

export const DUR = { fast: 120, base: 240, slow: 480 } as const;

// motion springs by perceived duration and bounce.
export const SPRING = {
  snappy: { type: 'spring', visualDuration: 0.24, bounce: 0.12 },
  gentle: { type: 'spring', visualDuration: 0.48, bounce: 0 },
} as const;

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// Fades an element in or out; under reduced motion a plain crossfade (no movement).
export function reveal(el: HTMLElement, show: boolean, rise = 8): void {
  if (show) el.hidden = false;
  const done = () => {
    if (!show) el.hidden = true;
  };
  if (reduced()) {
    void animate(el, { opacity: show ? [0, 1] : [1, 0] }, { duration: DUR.fast / 1000 }).then(done);
    return;
  }
  void animate(el, show ? { opacity: [0, 1], transform: [`translateY(${rise}px)`, 'translateY(0px)'] } : { opacity: [1, 0], transform: ['translateY(0px)', `translateY(${rise / 2}px)`] }, show ? SPRING.gentle : { duration: DUR.base / 1000, ease: 'easeIn' }).then(done);
}

export function pulse(el: HTMLElement): void {
  if (reduced()) return;
  void animate(el, { transform: ['scale(1)', 'scale(1.04)', 'scale(1)'] }, { duration: DUR.slow / 1000, ease: 'easeOut' });
}

// A gentle horizontal shake (rejections).
export function shake(el: HTMLElement): void {
  if (reduced()) return;
  void animate(el, { transform: ['translateX(0px)', 'translateX(-6px)', 'translateX(5px)', 'translateX(-3px)', 'translateX(1px)', 'translateX(0px)'] }, { duration: 0.42, ease: 'easeOut' });
}

// WebGL timing: progress 0..1 of a tween that started at t0 (ms), with a smooth ease.
export const easeInOut = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
export const easeOut = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : 1 - (1 - u) ** 3);
export function tween(t0: number, ms: number, now: number, ease: (u: number) => number = easeInOut): number {
  return ease(ms <= 0 ? 1 : (now - t0) / ms);
}
