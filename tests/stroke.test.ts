import { describe, expect, it } from 'vitest';
import { F1_MAX, F1_MIN, modeFrequency, pitchScale } from '../src/audio/dsp/modal';
import { meshShape } from '../src/draw/drum';
import { SHARP_CORNER } from '../src/mesh/mesher';
import { AREA_MAX, COARSE, FINE, INRADIUS_MIN, PX_PER_UNIT, REJECT_MESSAGES, strokeToShape, type RejectReason } from '../src/draw/stroke';
import { interiorAngle, selfIntersects, signedArea } from '../src/geom/polygon';
import { checkMesh } from '../src/mesh/quality';
import { solveDrum } from '../src/spectral/solve';
import { mulberry32 } from '../src/spectral/rng';
import { blob, dumbbell, fuzzStrokes, polyline, star } from './strokes';

const circle = (cx: number, cy: number, r: number, n = 200, turns = 1) => Array.from({ length: 2 * (n + 1) }, (_, i) => (i % 2 === 0 ? cx + r * Math.cos((2 * Math.PI * turns * (i >> 1)) / n) : cy + r * Math.sin((2 * Math.PI * turns * (i >> 1)) / n)));

// The whole path of a stroke: outline, then the coarse mesh (which reports shapes too thin for it).
function reason(points: number[]): RejectReason | 'ok' {
  const s = strokeToShape(points);
  if (!s.ok) return s.reason;
  const m = meshShape(s, 'coarse');
  return m.ok ? 'ok' : m.reason === 'thin' ? 'thin' : (() => { throw new Error(m.detail); })();
}

describe('stroke to drum outline', () => {
  it('size convention: a 300 px disk rings at about 132 Hz, and the size limits are the pitch limits', () => {
    const s = strokeToShape(circle(500, 400, 150));
    if (!s.ok) throw new Error(s.detail);
    const m = meshShape(s, 'fine');
    if (!m.ok) throw new Error(m.detail);
    const f1 = modeFrequency(solveDrum(m.mesh, { nev: 1 }).values[0]);
    console.log(`300 px disk: area ${s.area.toFixed(4)} world^2, f1 ${f1.toFixed(1)} Hz, guaranteed range [${s.f1Range[0].toFixed(1)}, ${s.f1Range[1].toFixed(1)}] Hz`);
    expect(f1).toBeGreaterThan(120);
    expect(f1).toBeLessThan(145);
    expect(AREA_MAX).toBeCloseTo(4 * Math.PI, 12);
    expect(INRADIUS_MIN).toBeCloseTo(0.26, 12);
    // Largest and smallest disks that pass, in px.
    console.log(`limits: disk diameters ${(2 * INRADIUS_MIN * PX_PER_UNIT).toFixed(0)} to ${(2 * Math.sqrt(AREA_MAX / Math.PI) * PX_PER_UNIT).toFixed(0)} px`);
  });

  it('orientation: clockwise and counter-clockwise strokes give the same counter-clockwise outline', () => {
    const ccw = circle(500, 400, 120);
    const cw = ccw.slice();
    for (let i = 0; i < cw.length; i += 2) cw[i + 1] = 800 - cw[i + 1];
    for (const pts of [ccw, cw]) {
      const s = strokeToShape(pts);
      if (!s.ok) throw new Error(s.detail);
      expect(signedArea(s.polygon)).toBeGreaterThan(0);
      // Smoothing and simplification keep the drawn area to within 1%.
      expect(Math.abs(s.area / (Math.PI * (120 / PX_PER_UNIT) ** 2) - 1)).toBeLessThan(0.01);
    }
  });

  it('open strokes are rejected; a small gap or an overshoot past the start closes the loop', () => {
    const rnd = mulberry32(5);
    expect(reason(blob(rnd, 500, 400, 150, { endGap: 120 }))).toBe('open');
    expect(reason(blob(rnd, 500, 400, 150, { endGap: 15 }))).toBe('ok');
    expect(reason(blob(rnd, 500, 400, 150, { overshoot: 0.4 }))).toBe('ok');
    expect(reason(polyline([100, 100, 500, 100, 500, 400], 20, false))).toBe('open');
  });

  it('self-intersecting outlines are rejected', () => {
    const eight = Array.from({ length: 402 }, (_, i) => (i % 2 === 0 ? 500 + 200 * Math.sin((2 * Math.PI * (i >> 1)) / 200) : 400 + 100 * Math.sin((4 * Math.PI * (i >> 1)) / 200)));
    expect(reason(eight)).toBe('self-intersecting');
    expect(reason(circle(500, 400, 150, 300, 2))).toBe('self-intersecting'); // drawn round twice
    // A limacon with an inner loop: it crosses itself mid-stroke, which is not an overshoot.
    const lim = Array.from({ length: 402 }, (_, i) => {
      const t = (2 * Math.PI * (i >> 1)) / 200;
      const r = 150 * (0.5 + Math.cos(t));
      return i % 2 === 0 ? 500 + r * Math.cos(t) : 400 + r * Math.sin(t);
    });
    expect(reason(lim)).toBe('self-intersecting');
    // A bow tie.
    expect(reason(polyline([100, 100, 500, 400, 500, 100, 100, 400], 10, true))).toBe('self-intersecting');
  });

  it('tiny, too small, too large', () => {
    expect(reason([500, 400])).toBe('tiny');
    expect(reason([])).toBe('tiny');
    expect(reason(circle(500, 400, 8))).toBe('tiny');
    expect(reason(circle(500, 400, 40))).toBe('too-small'); // radius 0.22 < 0.26: would ring at ~500 Hz
    expect(reason(circle(500, 400, 50))).toBe('ok');
    expect(reason(circle(500, 400, 355))).toBe('ok');
    expect(reason(circle(500, 400, 380))).toBe('too-large'); // radius 2.11 > 2: below 55 Hz
    expect(reason(polyline([100, 100, 900, 100, 900, 160, 100, 160], 20, true))).toBe('too-small'); // 60 px wide
  });

  it('spiky and near-degenerate outlines: sharp corners are cut, slivers rejected, nothing throws', () => {
    const rnd = mulberry32(8);
    const s = strokeToShape(star(rnd, 500, 400, 300, 5, 0.45));
    if (!s.ok) throw new Error(s.detail);
    let sharpest = Infinity;
    for (let i = 0; i < s.polygon.length / 2; i++) sharpest = Math.min(sharpest, interiorAngle(s.polygon, i));
    // Tips are 45 degrees. Smoothing rounds them a little; at the scale of the mesh spacing each one either still reads
    // sharper than 80 degrees and is cut, or is blunt enough to mesh as it is.
    const m = meshShape(s, 'fine');
    console.log(`5-point star: ${s.clippedCorners} corners cut, sharpest remaining ${((sharpest * 180) / Math.PI).toFixed(1)} deg, fine mesh ${m.ok ? `${m.stats.vertices} vertices, min angle ${m.stats.minAngle.toFixed(1)}` : m.reason}`);
    expect(s.clippedCorners).toBeGreaterThan(0);
    expect(sharpest).toBeGreaterThanOrEqual(SHARP_CORNER);
    expect(m.ok).toBe(true);
    expect(reason(blob(rnd, 500, 400, 300, { wobble: 0 }).map((v, i) => (i % 2 ? 400 + (v - 400) * 0.02 : v)))).toBe('too-small');
    expect(reason(Array.from({ length: 200 }, (_, i) => (i % 2 === 0 ? 300 + ((i >> 1) % 2) * 200 : 400)))).not.toBe('ok');
    // A neck 3 px wide between two lobes is meshed with local refinement and keeps the quality rules.
    const db = strokeToShape(dumbbell(500, 400, 150, 60, 3));
    if (!db.ok) throw new Error(db.detail);
    const dm = meshShape(db, 'coarse');
    if (!dm.ok) throw new Error(dm.detail);
    const dq = checkMesh(dm.mesh, db.polygon);
    console.log(`dumbbell, 3 px neck: coarse mesh ${dq.vertices} vertices, min angle ${dq.minAngle.toFixed(1)}`);
    expect(dq.minAngle).toBeGreaterThanOrEqual(25);
    expect(dq.allBoundaryTriangles).toBe(0);
    // A channel 2 px wide and 600 px long is below the mesh scale: too thin.
    expect(reason(polyline([100, 100, 500, 100, 500, 300, 1100, 300, 1100, 302, 500, 302, 500, 500, 100, 500], 20, true))).toBe('thin');
  });

  it('every rejection reason has an on-screen message', () => {
    for (const r of ['tiny', 'open', 'self-intersecting', 'too-small', 'too-large', 'thin'] as const) expect(REJECT_MESSAGES[r].length).toBeGreaterThan(10);
  });
});

describe('fuzz: 1000 random and adversarial strokes', () => {
  it('each yields a drum or a rejection reason, never an exception; every accepted shape meshes to the rules', () => {
    const cases = fuzzStrokes(1000);
    const counts = new Map<string, number>();
    const byKind = new Map<string, Map<string, number>>();
    const errors: string[] = [];
    const angles: number[] = [];
    const hist = new Array(12).fill(0);
    let worstAngle = Infinity;
    let maxCoarse = 0;
    let minCoarse = Infinity;
    let maxFine = 0;
    let accepted = 0;
    let pitchChecked = 0;
    let f1min = Infinity;
    let f1max = 0;
    let clipped = 0;
    const timing = { stroke: 0, coarse: 0, fine: 0 };
    for (const [idx, c] of cases.entries()) {
      let outcome: string;
      try {
        let t = performance.now();
        const s = strokeToShape(c.points);
        timing.stroke += performance.now() - t;
        if (!s.ok) outcome = s.reason;
        else {
          if (selfIntersects(s.polygon) || !(signedArea(s.polygon) > 0)) throw new Error('accepted outline is not simple and counter-clockwise');
          t = performance.now();
          const coarse = meshShape(s, 'coarse', idx);
          timing.coarse += performance.now() - t;
          if (!coarse.ok) {
            if (coarse.reason !== 'thin') throw new Error(`coarse mesher: ${coarse.reason} ${coarse.detail}`);
            outcome = 'thin';
          } else {
            t = performance.now();
            const fine = meshShape(s, 'fine', idx);
            timing.fine += performance.now() - t;
            if (!fine.ok) throw new Error(`coarse meshed but fine failed: ${fine.reason} ${fine.detail}`);
            for (const [lvl, m, lim] of [['coarse', coarse, COARSE.max], ['fine', fine, FINE.max]] as const) {
              const q = checkMesh(m.mesh, s.polygon);
              if (!q.manifold || !q.conforming) throw new Error(`${lvl}: ${q.detail}`);
              if (q.allBoundaryTriangles) throw new Error(`${lvl}: ${q.allBoundaryTriangles} all-boundary triangles`);
              if (q.minAngle < 25) throw new Error(`${lvl}: min angle ${q.minAngle}`);
              if (q.vertices > lim) throw new Error(`${lvl}: ${q.vertices} vertices`);
              if (m.stats.tips) throw new Error(`${lvl}: mesher found sharp corners the stroke pipeline missed`);
              worstAngle = Math.min(worstAngle, q.minAngle);
              q.angleHistogram.forEach((n, i) => (hist[i] += n));
              angles.push(q.minAngle);
            }
            maxCoarse = Math.max(maxCoarse, coarse.stats.vertices);
            minCoarse = Math.min(minCoarse, coarse.stats.vertices);
            maxFine = Math.max(maxFine, fine.stats.vertices);
            clipped += s.clippedCorners;
            // The pitch range holds without rescaling: every accepted drum has f_1 in [55, 440] Hz on the coarse mesh
            // (the larger P1 eigenvalue), checked on every fourth accepted shape.
            if (accepted % 4 === 0) {
              const lam = solveDrum(coarse.mesh, { nev: 1 }).values[0];
              const f1 = modeFrequency(lam);
              f1min = Math.min(f1min, f1);
              f1max = Math.max(f1max, f1);
              if (pitchScale(lam) !== 1 || f1 < s.f1Range[0] - 1e-9) throw new Error(`f1 ${f1} outside [${F1_MIN}, ${F1_MAX}] or below its Faber-Krahn bound ${s.f1Range[0]}`);
              pitchChecked++;
            }
            accepted++;
            outcome = 'drum';
          }
        }
      } catch (err) {
        outcome = 'EXCEPTION';
        errors.push(`#${idx} ${c.kind}: ${err instanceof Error ? err.message : String(err)}`);
      }
      counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
      if (!byKind.has(c.kind)) byKind.set(c.kind, new Map());
      const k = byKind.get(c.kind)!;
      k.set(outcome, (k.get(outcome) ?? 0) + 1);
    }
    const fmt = (m: Map<string, number>) => [...m].map(([k, v]) => `${k} ${v}`).join(', ');
    console.log(
      `outcomes: ${fmt(counts)}\n` +
        [...byKind].map(([k, m]) => `  ${k.padEnd(13)} ${fmt(m)}`).join('\n') +
        `\naccepted ${accepted}: coarse ${minCoarse} to ${maxCoarse} vertices, fine up to ${maxFine}; ${clipped} sharp corners cut\n` +
        `min angle over all ${angles.length} meshes ${worstAngle.toFixed(2)} deg; triangles by smallest angle (5-degree bins from 25): ${hist.slice(5).join(' ')}\n` +
        `f1 on ${pitchChecked} solved coarse meshes: ${f1min.toFixed(1)} to ${f1max.toFixed(1)} Hz, pitchScale 1 for all\n` +
        `time per stroke: outline ${(timing.stroke / cases.length).toFixed(2)} ms, coarse mesh ${(timing.coarse / Math.max(1, accepted)).toFixed(1)} ms, fine mesh ${(timing.fine / Math.max(1, accepted)).toFixed(1)} ms` +
        (errors.length ? `\nERRORS:\n${errors.slice(0, 20).join('\n')}` : ''),
    );
    expect(errors).toEqual([]);
    expect(accepted).toBeGreaterThan(200);
  });
});
