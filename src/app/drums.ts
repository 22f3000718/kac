import { makeDrumData, modeFrequency, type DrumData } from '../audio/dsp/modal';

// DrumData from a solve: the worker's float32 rows and gradients when it sent them, else made here.
export function drumDataOf(r: Pick<DrumJobDone, 'values' | 'modes' | 'nVertices' | 'rows' | 'gradX' | 'gradY'>): DrumData {
  if (!r.rows) return makeDrumData(r.values, r.modes, r.nVertices);
  return { lambdas: Float64Array.from(r.values), rows: r.rows, nModes: r.values.length, nVertices: r.nVertices, grads: r.gradX && r.gradY ? { gx: r.gradX, gy: r.gradY } : undefined };
}
import type { DrumJobDone } from '../draw/protocol';
import { inradius, signedArea } from '../geom/polygon';
import { PointLocator } from '../geom/locator';
import { DrumRenderer } from '../render/drumRenderer';
import { drawRing } from '../render/ring';
import type { Mat4 } from '../render/gl';
import { MAX_MODE_TEXELS } from '../render/shaders';
import type { Mesh } from '../spectral/mesh';
import { pick, type Rect } from './camera';
import { easeOut } from './motion';
import type { Sound } from './sound';
import type { AppState } from './context';
import { timed } from './timing';

const NC = 4 * MAX_MODE_TEXELS;

export interface Drum {
  id: string;
  outline: Float64Array; // world units
  mesh: Mesh;
  data: DrumData;
  renderer: DrumRenderer;
  locator: PointLocator;
  f1: number;
  disp: Float32Array;
  field: Float32Array;
  center: [number, number]; // inradius centre: a point well inside, for programmatic strikes
  size: number; // inradius
  phiRms: number; // rms of a normalized mode (int phi^2 = 1) over the drum: 1 / sqrt(area)
  peak: number; // loudest level of the current ring, for the height and colour scale
  rings: { x: number; y: number; t0: number }[]; // strike glows (decorative), performance.now() times
}

export interface DrawLook {
  dpr: number;
  amplitude: number;
  tint?: number;
  idle?: number; // 0..1: a slow breathing of mode 1 while the drum is silent (visual only)
  fade?: number;
  reveal?: number; // rim drawn up to this fraction of its length
  flood?: [number, number, number, number];
}

const RING_MS = 320;
const BREATH_S = 4.2;

// Drums on screen, shared by the modes: install from a solve, draw into a rect with any camera, strike by pointer.
export class Drums {
  readonly map = new Map<string, Drum>();
  hdr = false; // set by the shell: the scene goes through the HDR pipeline (linear output, emissive lines)
  reducedMotion = () => false;
  state: AppState | null = null;
  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly sound: Sound,
  ) {}

  install(id: string, r: Pick<DrumJobDone, 'vertices' | 'triangles' | 'values' | 'modes' | 'nVertices' | 'rows' | 'gradX' | 'gradY'>, outline: ArrayLike<number>, data?: DrumData): Drum {
    const mesh = { vertices: r.vertices, triangles: r.triangles };
    const t = <T>(what: string, f: () => T) => (this.state ? timed(this.state, `${what} (${id})`, f) : f());
    const d0 = data ?? t('drum data', () => drumDataOf(r));
    this.map.get(id)?.renderer.dispose();
    t('sound load', () => this.sound.load(id, d0));
    const renderer = t('renderer', () => new DrumRenderer(this.gl, mesh, d0));
    const locator = t('locator', () => new PointLocator(mesh));
    const d = { id, outline: Float64Array.from(outline), mesh, data: d0, renderer, locator, f1: modeFrequency(r.values[0]), disp: new Float32Array(NC), field: new Float32Array(NC), phiRms: 1 / Math.sqrt(Math.abs(signedArea(outline))), peak: 0, rings: this.map.get(id)?.rings ?? [] } as Drum;
    // The inscribed circle is only needed for programmatic strikes: computed on first use, off the install path.
    let ins: { r: number; x: number; y: number } | null = null;
    const o = Float64Array.from(outline);
    Object.defineProperties(d, {
      center: { get: () => ((ins ??= inradius(o)), [ins.x, ins.y]) },
      size: { get: () => (ins ??= inradius(o)).r },
    });
    this.map.set(id, d);
    return d;
  }

  drop(id: string): void {
    const d = this.map.get(id);
    if (!d) return;
    d.renderer.dispose();
    this.map.delete(id);
    this.sound.unload(id);
  }

  dropAll(keep: (id: string) => boolean = () => false): void {
    for (const id of [...this.map.keys()]) if (!keep(id)) this.drop(id);
  }

  // Draws a drum into `r` (CSS px) of a canvas `cssH` tall.
  draw(d: Drum, vp: Mat4, r: Rect, cssH: number, t: number, o: DrawLook): void {
    const gl = this.gl;
    const level = this.sound.coefficients(d.id, t, d.disp);
    d.field.set(d.disp);
    // The displacement u = sum c_n phi_n is about level * phiRms in size. Scaled by the ring's peak, the membrane rises to
    // about 0.22 of its radius at the strike and settles as the sound decays.
    if (level > d.peak || level < 0.02 * d.peak) d.peak = level;
    let height = d.peak > 0 ? (o.amplitude * 0.22 * d.renderer.radius) / (d.peak * d.phiRms) : 0;
    let tint = d.peak > 0 ? (o.tint ?? 0.9) / (d.peak * d.phiRms) : 0;
    // Idle breathing of mode 1 while silent: a slow, small rise and fall (visual only, no sound). Mode 1 has no
    // interior nodal line, so nothing else is drawn.
    if ((o.idle ?? 0) > 0 && level === 0 && !this.reducedMotion()) {
      const m1 = d.renderer.modeMax[0] || 1;
      d.disp.fill(0);
      d.field.fill(0);
      d.disp[0] = o.idle! * Math.sin((2 * Math.PI * performance.now()) / 1000 / BREATH_S);
      height = (o.amplitude * 0.22 * d.renderer.radius) / m1;
      tint = 0.6 / m1;
    }
    const dpr = o.dpr;
    const w = Math.round(r.w * dpr);
    const h = Math.round(r.h * dpr);
    gl.viewport(Math.round(r.x * dpr), Math.round((cssH - r.y - r.h) * dpr), w, h);
    const hdr = this.hdr;
    d.renderer.draw(vp, d.disp, d.field, { height, lineHalfWidth: 0.9 * dpr, lineGain: Math.min(1, level / 0.03), tint, output: hdr ? 0 : 1, emissive: hdr ? 3.2 : 1.6, contours: 1, fade: o.fade, flood: o.flood });
    if ((o.reveal ?? 1) > 0) d.renderer.drawRim(vp, { viewport: [w, h], halfWidth: 1.1 * dpr, color: hdr ? [0.16, 0.55, 1.1] : [0.52, 0.74, 0.95], depthBias: 2e-4, reveal: o.reveal });
    // Strike glows: a short ring at the tap point, separate from the physics.
    const now = performance.now();
    while (d.rings.length && now - d.rings[0].t0 > RING_MS) d.rings.shift();
    for (const g of d.rings) {
      const u = (now - g.t0) / RING_MS;
      const R = d.renderer.radius * (this.reducedMotion() ? 0.12 : 0.03 + 0.2 * easeOut(u));
      const k = (1 - u) * (1 - u) * (hdr ? 2.4 : 0.8);
      drawRing(gl, vp, g.x, g.y, R, 1.2 * dpr, [1.0 * k, 0.86 * k, 0.72 * k], hdr ? 0 : 1); // warm white: not a nodal line
    }
  }

  // Pointer at CSS (x, y) in rect r seen through vp: strikes the drum if the ray hits it.
  strikeAt(d: Drum, vp: Mat4, r: Rect, x: number, y: number, velocity: number, time: number): boolean {
    const w = pick(vp, r, x, y);
    if (!w) return false;
    return this.strikeWorld(d, w[0], w[1], velocity, time);
  }

  strikeWorld(d: Drum, X: number, Y: number, velocity: number, time = performance.now()): boolean {
    const hit = d.locator.locate(X, Y);
    if (!hit) return false;
    d.rings.push({ x: X, y: Y, t0: performance.now() });
    void this.sound.strike(d.id, hit, velocity, time);
    return true;
  }

  // Centre, then two off-centre points, so the drum is heard with its higher modes.
  async strikeThree(d: Drum): Promise<void> {
    for (const [u, v] of [
      [0, 0],
      [0.45, 0.3],
      [-0.35, -0.5],
    ]) {
      this.strikeWorld(d, d.center[0] + u * d.size, d.center[1] + v * d.size, 0.9);
      await new Promise((res) => setTimeout(res, 380));
    }
  }
}

// Velocity from a pointer: pens and touch report pressure, a mouse reports 0.5 while pressed.
export function velocityOf(ev: PointerEvent): number {
  return ev.pointerType !== 'mouse' && ev.pressure > 0 && ev.pressure !== 0.5 ? Math.min(1, 0.35 + ev.pressure) : 0.9;
}
