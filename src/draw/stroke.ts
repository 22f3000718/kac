import { F1_MAX, F1_MIN, J01, PITCH_C } from '../audio/dsp/modal';
import { chaikinClosed, clipSharpCorners, dedupe, inradius, mergeShortEdges, perimeter, rdpClosed, resample, reversed, segmentsIntersect, selfIntersects, signedArea } from '../geom/polygon';
import { SHARP_CORNER, spacingFor } from '../mesh/mesher';

// Drawing scale: 180 CSS px per world unit. A disk drawn 300 px across has radius 0.833 and f_1 = 132 Hz.
export const PX_PER_UNIT = 180;

// The pitch range is enforced on the drawn size, with bounds that hold for every shape:
//  - Faber-Krahn, lambda_1 >= pi j01^2 / A, so f_1 >= F1_MIN whenever A <= pi (PITCH_C j01 / F1_MIN)^2 (a disk of
//    radius 2). P1 eigenvalues are upper bounds of the exact ones, so the computed f_1 obeys this too.
//  - Domain monotonicity with the inscribed disk of radius rho, lambda_1 <= j01^2 / rho^2, so f_1 <= F1_MAX whenever
//    rho >= PITCH_C j01 / F1_MAX (0.25). The 4% margin covers the P1 overestimate on the coarse mesh.
export const AREA_MAX = Math.PI * ((PITCH_C * J01) / F1_MIN) ** 2;
export const INRADIUS_MIN = (1.04 * PITCH_C * J01) / F1_MAX;

export const COARSE = { target: 700, max: 850 };
export const FINE = { target: 2600, max: 3000 };

export type RejectReason = 'tiny' | 'open' | 'self-intersecting' | 'too-small' | 'too-large' | 'thin';

export const REJECT_MESSAGES: Record<RejectReason, string> = {
  tiny: 'Too small to be a drum. Draw a bigger closed loop.',
  open: "The outline isn't closed. Finish near where you started.",
  'self-intersecting': 'The outline crosses itself. Draw a single loop.',
  'too-small': 'Too small or too narrow: it would ring above 440 Hz. Draw it bigger.',
  'too-large': 'Too big: it would ring below 55 Hz. Draw it smaller.',
  thin: 'Part of the shape is too thin to mesh. Avoid narrow necks and spikes.',
};

export interface DrawnShape {
  ok: true;
  polygon: Float64Array; // world units, counter-clockwise, y up
  area: number;
  inradius: number;
  perimeter: number;
  f1Range: [number, number]; // guaranteed bounds on f_1 (Faber-Krahn, inscribed disk)
  clippedCorners: number;
}

export interface Rejection {
  ok: false;
  reason: RejectReason;
  detail: string;
}

const RESAMPLE_PX = 5;
const RDP_PX = 0.5;
const MIN_LENGTH_PX = 40;

// An overshoot: the stroke ends by crossing its own first `tol` px (and that last stretch is under a quarter of the
// stroke). Returns the loop between the two crossings.
function cutOvershoot(p: Float64Array, tol: number): Float64Array | null {
  const n = p.length >> 1;
  const L = perimeter(p, false);
  const cum = new Float64Array(n);
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(p[2 * i] - p[2 * i - 2], p[2 * i + 1] - p[2 * i - 1]);
  for (let i = n - 2; i >= 0 && cum[i + 1] > 0.75 * L; i--) {
    for (let j = 0; j + 1 < i - 1 && cum[j] < tol; j++) {
      const [ax, ay, bx, by] = [p[2 * i], p[2 * i + 1], p[2 * i + 2], p[2 * i + 3]];
      const [cx, cy, dx, dy] = [p[2 * j], p[2 * j + 1], p[2 * j + 2], p[2 * j + 3]];
      if (!segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy)) continue;
      const den = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
      const u = den !== 0 ? ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / den : 0;
      const out = [ax + u * (bx - ax), ay + u * (by - ay)];
      for (let k = j + 1; k <= i; k++) out.push(p[2 * k], p[2 * k + 1]);
      return Float64Array.from(out);
    }
  }
  return null;
}

// Pointer samples (CSS px, y down, [x0, y0, x1, y1, ...]) to a drum outline in world units, or the reason it is not one.
export function strokeToShape(samples: ArrayLike<number>): DrawnShape | Rejection {
  const finite: number[] = [];
  for (let i = 0; i + 1 < samples.length; i += 2) if (Number.isFinite(samples[i]) && Number.isFinite(samples[i + 1])) finite.push(samples[i], samples[i + 1]);
  let pts: Float64Array = dedupe(finite, 0.5, false);
  const len = perimeter(pts, false);
  if (pts.length < 6 || len < MIN_LENGTH_PX) return { ok: false, reason: 'tiny', detail: `stroke ${len.toFixed(0)} px long` };

  pts = resample(pts, 2.5, false);
  const tol = Math.max(20, Math.min(60, 0.12 * len));
  let loop: Float64Array | null = cutOvershoot(pts, tol);
  if (!loop) {
    const n = pts.length >> 1;
    const gap = Math.hypot(pts[2 * n - 2] - pts[0], pts[2 * n - 1] - pts[1]);
    if (gap > tol) return { ok: false, reason: 'open', detail: `ends ${gap.toFixed(0)} px apart (closing distance ${tol.toFixed(0)} px)` };
    loop = pts;
  }
  pts = dedupe(loop, 0.5, true);
  if (pts.length < 6 || perimeter(pts) < MIN_LENGTH_PX) return { ok: false, reason: 'tiny', detail: 'loop too short' };

  let p: Float64Array = resample(pts, RESAMPLE_PX, true);
  p = chaikinClosed(p, 3);
  p = resample(p, RESAMPLE_PX, true);
  p = rdpClosed(p, RDP_PX);
  p = dedupe(p, 0.5, true);
  if (p.length < 6) return { ok: false, reason: 'tiny', detail: 'collapses to a line' };

  return finishOutline(Float64Array.from(p, (c, i) => (i % 2 === 0 ? c / PX_PER_UNIT : -c / PX_PER_UNIT)));
}

// The rest of the pipeline, on an outline in world units: orientation, crossing, the size limits and the mesh-scale
// treatment of short edges and sharp corners. Shared links go through it too, so a received outline meets the same
// rigorous bounds as a drawn one.
export function finishOutline(outline: Float64Array): DrawnShape | Rejection {
  let world: Float64Array = outline;
  if (world.length < 6 || world.length > 8000 || !world.every(Number.isFinite)) return { ok: false, reason: 'tiny', detail: 'not an outline' };
  const a0 = signedArea(world);
  if (a0 < 0) world = reversed(world);
  if (selfIntersects(world)) return { ok: false, reason: 'self-intersecting', detail: 'outline crosses itself' };
  const minArea = (MIN_LENGTH_PX / 2 / PX_PER_UNIT) ** 2;
  if (Math.abs(a0) < minArea) return { ok: false, reason: 'tiny', detail: `area ${(Math.abs(a0) * PX_PER_UNIT ** 2).toFixed(0)} px^2` };
  if (Math.abs(a0) > AREA_MAX) return { ok: false, reason: 'too-large', detail: `area ${Math.abs(a0).toFixed(2)} > ${AREA_MAX.toFixed(2)} world units^2` };

  // The outline at the scale of the fine mesh spacing h: no edge shorter than h, so a tip rounded off below that
  // scale reads as the corner it is.
  const h = spacingFor(Math.abs(a0), perimeter(world), FINE.target);
  world = mergeShortEdges(world, h);
  if (world.length < 6 || !(signedArea(world) > 0) || selfIntersects(world)) return { ok: false, reason: 'thin', detail: 'collapses at the mesh scale' };
  // Corners sharper than SHARP_CORNER (80 degrees) are cut at distance h: below 50 degrees no 25-degree mesh avoids a
  // triangle with all three vertices on the boundary, and near 60 degrees refinement may not terminate. This truncates
  // the drum at mesh scale; the eigenfunctions vanish at such a corner like r^(pi / theta), faster than r^2.25.
  const clip = clipSharpCorners(world, h, SHARP_CORNER);
  if (clip.tips.length && selfIntersects(clip.poly)) return { ok: false, reason: 'thin', detail: 'a sharp spike touches another part of the outline' };
  world = clip.poly;
  const area = signedArea(world);
  const rho = inradius(world).r;
  if (rho < INRADIUS_MIN) return { ok: false, reason: 'too-small', detail: `inradius ${rho.toFixed(3)} < ${INRADIUS_MIN.toFixed(3)} world units` };
  return {
    ok: true,
    polygon: world,
    area,
    inradius: rho,
    perimeter: perimeter(world),
    f1Range: [PITCH_C * J01 * Math.sqrt(Math.PI / area), (PITCH_C * J01) / rho],
    clippedCorners: clip.tips.length / 6,
  };
}
