import { modeFrequency } from '../audio/dsp/modal';
import { drawComb, MAX_LINES } from '../render/comb';
import type { Rect } from './camera';
import { stripTicks, stripX } from './stripScale';

// The spectrum strip, shared by every mode: a log-frequency axis from 40 Hz to 2 kHz with the As labelled, and one
// line per mode at f_n = c sqrt(lambda_n). A line's brightness is that mode's current envelope (the same formulas as
// the audio), relative to the loudest mode of the current ring. The mirror variant puts two combs either side of a
// centre line, for comparing spectra.

export interface Comb {
  lambdas: ArrayLike<number>;
  levels?: Float32Array | null; // per-mode envelopes; absent: every line at `still`
  still?: number; // brightness 0..1 of lines without levels (default 0.35)
  state?: { peak: number }; // carries the ring's peak between frames
}

const COLOR: [number, number, number] = [0.1, 0.72, 1.0];

export class Strip {
  private readonly plot: HTMLElement;
  private readonly lines = new Float32Array(4 * MAX_LINES);
  private mirror = false;
  private readonly sides: HTMLElement[] = [];
  constructor(
    private readonly gl: WebGL2RenderingContext,
    readonly el: HTMLElement,
  ) {
    this.plot = el.querySelector('.strip-plot')!;
    const axis = el.querySelector('.strip-axis');
    for (const t of stripTicks()) {
      if (axis) {
        const s = document.createElement('span');
        s.textContent = t.label;
        s.style.left = `${100 * t.x}%`;
        axis.append(s);
      }
      const tick = document.createElement('i');
      tick.style.left = `${100 * t.x}%`;
      this.plot.append(tick);
    }
  }

  // The plot's rect in CSS px within the canvas.
  rect(canvas: HTMLCanvasElement): Rect {
    const c = canvas.getBoundingClientRect();
    const r = this.plot.getBoundingClientRect();
    return { x: r.left - c.left, y: r.top - c.top, w: r.width, h: r.height };
  }

  // Hidden but still laid out (the stage is measured from it).
  setVisible(on: boolean): void {
    this.el.classList.toggle('off', !on);
  }

  // Mirror: two combs (sides labels the upper and lower one).
  setMirror(on: boolean, sides: [string, string] | null = null): void {
    this.mirror = on;
    this.el.classList.toggle('mirror', on);
    for (const s of this.sides) s.remove();
    this.sides.length = 0;
    if (on && sides)
      sides.forEach((text, i) => {
        const s = document.createElement('span');
        s.className = `strip-side ${i ? 'down' : 'up'}`;
        s.textContent = text;
        this.plot.append(s);
        this.sides.push(s);
      });
  }

  // One comb, or two (mirror: the first above the centre line, the second below).
  draw(canvas: HTMLCanvasElement, cssH: number, dpr: number, hdr: boolean, combs: Comb[]): void {
    if (this.el.hidden || this.el.classList.contains('off') || !combs.length) return;
    const gl = this.gl;
    const r = this.rect(canvas);
    const w = Math.round(r.w * dpr), h = Math.round(r.h * dpr);
    if (w <= 0 || h <= 0) return;
    gl.viewport(Math.round(r.x * dpr), Math.round((cssH - r.y - r.h) * dpr), w, h);
    let k = 0;
    combs.slice(0, this.mirror ? 2 : 1).forEach((c, i) => {
      const dir = this.mirror && i === 1 ? -1 : 1;
      let peak = 0;
      if (c.levels) for (let n = 0; n < c.lambdas.length; n++) peak = Math.max(peak, c.levels[n]);
      if (c.state) {
        if (peak > c.state.peak || peak < 0.02 * c.state.peak) c.state.peak = peak;
        peak = c.state.peak;
      }
      for (let n = 0; n < c.lambdas.length && k < MAX_LINES; n++) {
        const x = stripX(modeFrequency(c.lambdas[n]));
        if (x < 0 || x > 1) continue;
        const b = c.levels ? (peak > 0 ? Math.min(1, c.levels[n] / peak) : 0) : (c.still ?? 0.35);
        this.lines.set([x, (this.mirror ? 0.46 : 0.92) * (0.22 + 0.78 * b), hdr ? 0.3 + 4.5 * b * b : 0.3 + 0.7 * b, dir], 4 * k++);
      }
    });
    drawComb(gl, this.lines, k, w, h, this.mirror ? 0.5 : 0.04, 2 * dpr, COLOR, hdr ? 0 : 1);
  }
}
