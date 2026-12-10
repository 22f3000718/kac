import type { Parallax, Rect } from './camera';
import type { Drums } from './drums';
import type { Labels } from './labels';
import type { Strip } from './strip';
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
  strip: Strip;
  labels: Labels;
  stageRect(): Rect; // the stage above the spectrum strip, CSS px within the canvas
  math(): boolean; // the "Show the math" layer is on
  sheet(text: string): void; // the one-line summary of the side panel (the collapsed bottom sheet on phones)
  band(content: HTMLElement | null): void; // the hero or story card at the top of the stage (shapes fit below it)
  cue(text: string | null, warn?: boolean): void; // the one-line cue under the band
  explain(key: string, text: string): void; // a plain caption the first time a beginner meets something (once ever)
  go(mode: string): void; // switch mode
  api<K extends keyof Apis>(mode: K): Apis[K];
  storyActive(): boolean;
}

// What the story (and share links) drive in each mode.
export interface DrawApi {
  intro(): void; // make sure the preset intro drum is on stage
  clear(): void; // an empty stage
  drawn(): Float64Array | null; // the visitor's drawn drum (world units), if one is on stage
  strikes(): { intro: number; drawn: number };
  load(outline: Float64Array): string | null; // a received outline: placed and solved, or the plain reason it can't be
}
export type HiddenSpec = { kind: 'game'; game: number } | { kind: 'outline'; outline: Float64Array; label: string };
export interface HearApi {
  hide(spec: HiddenSpec): void;
  hidden(): HiddenSpec | null;
  listens(): number;
  listen(): void;
  investigate(): void;
  reveal(): void;
  onEvent(cb: ((e: { type: 'estimates'; area: number; perimeter: number } | { type: 'progress' } | { type: 'done' }) => void) | null): void;
  outcome(): null | { verdict: string; bestFits: boolean; shapeError: number | null };
}
export interface IsoApi {
  view(v: 'pair' | 'gww' | 'decoy'): void;
  ready(): boolean;
  strikeBoth(): void;
  bothStrikes(): number;
}
export interface Apis {
  draw: DrawApi;
  hear: HearApi;
  iso: IsoApi;
}

export interface Mode {
  enter(): void;
  exit(): void;
  layout(): void;
  frame(now: number): void; // after the shell cleared both canvases
  down(ev: PointerEvent, x: number, y: number): void;
  move(ev: PointerEvent, x: number, y: number): void;
  up(ev: PointerEvent, x: number, y: number): void;
  shapes?(): number[][]; // outlines drawn on the stage, projected to CSS px (x, y pairs), for the layout check
  api?: DrawApi | HearApi | IsoApi;
}

// Exposed as window.__app for the browser checks.
export interface AppState {
  ready: boolean;
  error: string;
  math: boolean;
  mode: string;
  drawErrors: string[];
  story: { active: boolean; step: string; index: number; done: boolean; fallback: string; outcome: null | { title: string; verdict: string; bestFits: boolean; shapeError: number | null } };
  hero: boolean;
  draw: { drum: string; level: string; tilted: boolean; runs: { outcome: string; coarseMs: number | null; fineMs: number | null }[] };
  hear: { hiddenReady: boolean; hiddenKind: string; investigation: null | { kind: 'mystery' | 'gww' | 'decoy'; done: boolean; verdict: string | null; fits: boolean[]; ms: number; error: string } };
  iso: { done: boolean; view: string; check: null | { kind: 'gww' | 'decoy'; done: boolean; verdict: string | null; fits: boolean[]; error: string } };
  // log: rendered-frame times and main-thread work per rendered frame (ms), the last 2000, for the browser checks.
  // slow: main-thread steps over 8 ms, labelled (the long-task check attributes long tasks with them).
  slow: { what: string; ms: number; at: number }[];
  render: { pipeline: 'ldr' | 'hdr'; tier: number; dpr: number; bloomMips: number; samples: number; frameMs: number; note: string; log: { at: number[]; work: number[] } };
}

export const COLORS = {
  membrane: [143, 211, 255] as const,
  accent: [95, 212, 255] as const,
  truth: [255, 154, 82] as const, // the warm of the displacement pair
  fit: [143, 224, 168] as const,
  nofit: [240, 162, 143] as const,
  dim: '#8c97a8',
  ink: '#e6edf5',
};

// One accent: the three searches differ by line style, not hue (solid, dashed, dotted), with matching swatches.
export const SEARCH_STYLES = [
  { dash: [] as number[], alpha: 1, swatch: '#5fd4ff' },
  { dash: [10, 6], alpha: 0.85, swatch: 'repeating-linear-gradient(90deg, #5fd4ff 0 5px, transparent 5px 8px)' },
  { dash: [2, 5], alpha: 0.85, swatch: 'repeating-linear-gradient(90deg, #5fd4ff 0 2px, transparent 2px 5px)' },
];

export const rgba = (c: readonly [number, number, number], a: number) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`;

export function splitRect(r: Rect, n: number, vertical: boolean): Rect[] {
  return Array.from({ length: n }, (_, i) => (vertical ? { x: r.x, y: r.y + (i * r.h) / n, w: r.w, h: r.h / n } : { x: r.x + (i * r.w) / n, y: r.y, w: r.w / n, h: r.h }));
}
