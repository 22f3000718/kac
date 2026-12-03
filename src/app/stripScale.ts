// The spectrum strip's frequency axis: logarithmic, so every octave has the same width.
export const STRIP_MIN_HZ = 40;
export const STRIP_MAX_HZ = 2000;

export function stripX(hz: number): number {
  return Math.log(hz / STRIP_MIN_HZ) / Math.log(STRIP_MAX_HZ / STRIP_MIN_HZ);
}

// Octave ticks at the As: A1 = 55 Hz up to A6 = 1760 Hz.
export function stripTicks(): { label: string; hz: number; x: number }[] {
  const out = [];
  for (let k = 1, hz = 55; hz <= STRIP_MAX_HZ; k++, hz *= 2) out.push({ label: `A${k}`, hz, x: stripX(hz) });
  return out;
}
