import type { Parallax, Rect } from './camera';
import type { Drums } from './drums';
import type { Sound } from './sound';

// What every mode gets from the shell.
export interface Ctx {
  gl: WebGL2RenderingContext;
  canvas: HTMLCanvasElement;
  ink: CanvasRenderingContext2D;
  sound: Sound;
  drums: Drums;
  size(): { w: number; h: number; dpr: number }; // CSS px
  reducedMotion(): boolean;
  parallax(): Parallax; // pointer parallax for tilted cameras (zero under reduced motion)
  status(text: string): void;
  hint(text: string | null, small?: string): void;
  side: HTMLElement;
  state: AppState;
}

export interface Mode {
  enter(): void;
  exit(): void;
  layout(): void;
  frame(now: number): void; // after the shell cleared both canvases
  down(ev: PointerEvent, x: number, y: number): void;
  move(ev: PointerEvent, x: number, y: number): void;
  up(ev: PointerEvent, x: number, y: number): void;
}

// Exposed as window.__app for the browser checks.
export interface AppState {
  ready: boolean;
  error: string;
  mode: string;
  drawErrors: string[];
  draw: { drum: string; level: string; tilted: boolean; runs: { outcome: string; coarseMs: number | null; fineMs: number | null }[] };
  hear: { hiddenReady: boolean; investigation: null | { kind: 'mystery' | 'gww' | 'decoy'; done: boolean; verdict: string | null; fits: boolean[]; ms: number; error: string } };
  iso: { done: boolean };
  // log: rendered-frame times and main-thread work per rendered frame (ms), the last 2000, for the browser checks.
  render: { pipeline: 'ldr' | 'hdr'; tier: number; dpr: number; bloomMips: number; samples: number; frameMs: number; note: string; log: { at: number[]; work: number[] } };
}

export const COLORS = {
  membrane: [143, 211, 255] as const,
  truth: [255, 197, 107] as const,
  fit: [159, 224, 176] as const,
  nofit: [240, 162, 143] as const,
  dim: '#7a8597',
  ink: '#dbe3ee',
  // One hue per search, so three morphs can be told apart.
  searches: ['#8fd3ff', '#c7a6ff', '#7fe3c8'],
};

export const rgba = (c: readonly [number, number, number], a: number) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;

export function splitRect(r: Rect, n: number, vertical: boolean): Rect[] {
  return Array.from({ length: n }, (_, i) => (vertical ? { x: r.x, y: r.y + (i * r.h) / n, w: r.w, h: r.h / n } : { x: r.x + (i * r.w) / n, y: r.y, w: r.w / n, h: r.h }));
}
