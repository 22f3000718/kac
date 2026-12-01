import { makeDrumData, type DrumData } from '../audio/dsp/modal';
import { PointLocator } from '../geom/locator';
import { p1ZeroSet } from '../geom/nodal';
import { DrumRenderer } from '../render/drumRenderer';
import { ortho } from '../render/gl';
import { MAX_MODE_TEXELS } from '../render/shaders';
import { SpectralWorker } from '../spectral/client';
import type { Mesh } from '../spectral/mesh';
import { gwwMesh } from '../spectral/meshgen/gww';
import { rectangleMesh } from '../spectral/meshgen/rectangle';
import { mulberry32 } from '../spectral/rng';
import { VisualVoices } from '../visual/voices';

const NC = 4 * MAX_MODE_TEXELS;
const SIZE = 800;
const MARGIN = 40;
const result: { done: boolean; ok: boolean; error: string; renderer: string; readback: unknown[]; nodal: unknown[] } = {
  done: false,
  ok: false,
  error: '',
  renderer: '',
  readback: [],
  nodal: [],
};
(window as unknown as { __glcheck: typeof result }).__glcheck = result;
const log: string[] = [];
const print = (s: string) => {
  log.push(s);
  document.getElementById('out')!.textContent = log.join('\n');
};

// Shader displacement and field at sampled vertices vs a double-precision CPU sum of the same float32 data.
function readback(gl: WebGL2RenderingContext, name: string, mesh: Mesh, data: DrumData): boolean {
  const r = new DrumRenderer(gl, mesh, data);
  const voices = new VisualVoices(48000);
  voices.loadDrum(name, data);
  const loc = new PointLocator(mesh);
  const rnd = mulberry32(9);
  let id = 0;
  while (id < 6) {
    const v = Math.floor((rnd() * mesh.vertices.length) / 2);
    const hit = loc.locate(mesh.vertices[2 * v] * 0.98 + 0.01 * r.center[0], mesh.vertices[2 * v + 1] * 0.98 + 0.01 * r.center[1]);
    if (!hit) continue;
    voices.prepare(id, name, hit.vertices, hit.weights, 0.4 + 0.6 * rnd());
    voices.started({ id, frame: Math.round(48000 * 0.05 * id), stole: false, stolenId: null, dropped: [] });
    id++;
  }
  let worst = 0;
  let worstRel = 0;
  let top = 0;
  let samples = 0;
  for (const t of [0.31, 0.77, 1.4]) {
    const disp = new Float32Array(NC);
    voices.coefficients(name, t, disp);
    const field = new Float32Array(NC);
    for (let n = 0; n < data.nModes; n++) field[n] = 2 * rnd() - 1;
    const verts = Int32Array.from({ length: 2000 }, (_, i) => (i < 1000 ? i * Math.floor(data.nVertices / 1000) : Math.floor(rnd() * data.nVertices)));
    const gpu = r.probe(verts, disp, field);
    for (let i = 0; i < verts.length; i++) {
      const v = verts[i];
      let u = 0;
      let f = 0;
      let mag = 0;
      for (let n = 0; n < data.nModes; n++) {
        const phi = data.rows[v * data.nModes + n];
        u += disp[n] * phi;
        f += field[n] * phi;
        mag += Math.abs(disp[n] * phi) + Math.abs(field[n] * phi);
      }
      const e = Math.max(Math.abs(gpu[2 * i] - u), Math.abs(gpu[2 * i + 1] - f));
      worst = Math.max(worst, e);
      worstRel = Math.max(worstRel, e / Math.max(mag, 1e-30));
      top = Math.max(top, Math.abs(u), Math.abs(f));
      samples++;
    }
  }
  const ok = worst < 1e-4;
  result.readback.push({ name, samples, worst, worstRel, top, ok });
  print(`${ok ? 'PASS' : 'FAIL'} readback ${name}: ${samples} vertex samples at 3 times, max |GPU - CPU| = ${worst.toExponential(2)} (values up to ${top.toFixed(3)}; relative to sum |terms| ${worstRel.toExponential(2)})`);
  return ok;
}

// Renders the static nodal pattern of modes 1..10 top-down into an 800 x 800 RGBA8 target and compares the lit
// pixels with the CPU zero set of the same P1 eigenvector, both ways: every lit pixel centre within 1 px of a
// segment, and every point of every segment within 1 px of a lit pixel centre.
function nodal(gl: WebGL2RenderingContext, mesh: Mesh, data: DrumData, shots: HTMLElement): boolean {
  const r = new DrumRenderer(gl, mesh, data);
  const S = SIZE - 2 * MARGIN;
  const vp = ortho(-MARGIN / S, 1 + MARGIN / S, -MARGIN / S, 1 + MARGIN / S, -1, 1);
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, SIZE, SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  const fb = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const px = new Uint8Array(SIZE * SIZE * 4);
  let allOk = true;
  for (let n = 0; n < 10; n++) {
    const field = new Float32Array(NC);
    field[n] = 1;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.viewport(0, 0, SIZE, SIZE);
    gl.disable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    r.draw(vp, new Float32Array(NC), field, { height: 0, lineHalfWidth: 0.75, lineGain: 1, tint: 0, debug: true });
    gl.readPixels(0, 0, SIZE, SIZE, gl.RGBA, gl.UNSIGNED_BYTE, px);

    const eps = r.zeroEps(field);
    const vals = Float64Array.from({ length: data.nVertices }, (_, v) => {
      const x = data.rows[v * data.nModes + n];
      return Math.abs(x) < eps ? 0 : x;
    });
    const seg = p1ZeroSet(mesh, vals).map((c) => MARGIN + c * S); // pixel units, origin at the bottom-left corner
    // Bucket segments in 4 px cells for distance queries.
    const C = 4;
    const nc = Math.ceil(SIZE / C);
    const buckets: number[][] = Array.from({ length: nc * nc }, () => []);
    for (let s = 0; s < seg.length; s += 4) {
      const i0 = Math.max(0, Math.floor((Math.min(seg[s], seg[s + 2]) - 2) / C));
      const i1 = Math.min(nc - 1, Math.floor((Math.max(seg[s], seg[s + 2]) + 2) / C));
      const j0 = Math.max(0, Math.floor((Math.min(seg[s + 1], seg[s + 3]) - 2) / C));
      const j1 = Math.min(nc - 1, Math.floor((Math.max(seg[s + 1], seg[s + 3]) + 2) / C));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) buckets[j * nc + i].push(s);
    }
    const distToSeg = (x: number, y: number) => {
      let best = Infinity;
      for (const s of buckets[Math.min(nc - 1, Math.floor(y / C)) * nc + Math.min(nc - 1, Math.floor(x / C))]) {
        const ax = seg[s], ay = seg[s + 1], bx = seg[s + 2], by = seg[s + 3];
        const dx = bx - ax, dy = by - ay;
        const L = dx * dx + dy * dy;
        const u = L > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / L)) : 0;
        best = Math.min(best, Math.hypot(x - ax - u * dx, y - ay - u * dy));
      }
      return best;
    };
    const lit = (i: number, j: number) => i >= 0 && j >= 0 && i < SIZE && j < SIZE && px[4 * (j * SIZE + i)] >= 128;
    let litCount = 0;
    let worstPixel = 0;
    for (let j = 0; j < SIZE; j++) {
      for (let i = 0; i < SIZE; i++) {
        if (!lit(i, j)) continue;
        litCount++;
        worstPixel = Math.max(worstPixel, distToSeg(i + 0.5, j + 0.5));
      }
    }
    let worstGap = 0;
    let gaps = 0;
    let gapVertexDist = 0;
    let length = 0;
    for (let s = 0; s < seg.length; s += 4) {
      const L = Math.hypot(seg[s + 2] - seg[s], seg[s + 3] - seg[s + 1]);
      length += L;
      const steps = Math.max(1, Math.ceil(L / 0.25));
      for (let k = 0; k <= steps; k++) {
        const x = seg[s] + ((seg[s + 2] - seg[s]) * k) / steps;
        const y = seg[s + 1] + ((seg[s + 3] - seg[s + 1]) * k) / steps;
        let best = Infinity;
        for (let j = Math.floor(y) - 2; j <= Math.floor(y) + 2; j++) for (let i = Math.floor(x) - 2; i <= Math.floor(x) + 2; i++) if (lit(i, j)) best = Math.min(best, Math.hypot(i + 0.5 - x, j + 0.5 - y));
        worstGap = Math.max(worstGap, best);
        if (best > 1) {
          gaps++;
          let near = Infinity;
          for (let q = 0; q < mesh.vertices.length; q += 2) near = Math.min(near, Math.hypot(MARGIN + mesh.vertices[q] * S - x, MARGIN + mesh.vertices[q + 1] * S - y));
          gapVertexDist = Math.max(gapVertexDist, near);
        }
      }
    }
    // Done-when: every lit pixel within 1 px of the P1 zero set. Coverage (no part of the zero set left undrawn) is an
    // extra check with its own bound: lines are drawn per triangle, so where the zero set passes a fraction of a pixel
    // from a mesh vertex, fan triangles without a sign change leave a notch of up to about 1.5 px.
    const ok = litCount > 0 && worstPixel <= 1 && worstGap <= 1.5;
    allOk &&= ok;
    result.nodal.push({ mode: n + 1, litCount, segments: seg.length / 4, worstPixel, worstGap, gaps, gapVertexDist, ok });
    const gapNote = gaps ? ` (${gaps} samples over 1 px, all within ${gapVertexDist.toFixed(2)} px of a mesh vertex)` : '';
    print(`${ok ? 'PASS' : 'FAIL'} nodal mode ${String(n + 1).padStart(2)}: ${litCount} lit px, ${seg.length / 4} P1 zero segments (${length.toFixed(0)} px), worst lit-pixel distance ${worstPixel.toFixed(3)} px, worst segment-to-lit-pixel gap ${worstGap.toFixed(3)} px${gapNote}`);

    const c = document.createElement('canvas');
    c.width = c.height = 200;
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(200, 200);
    for (let j = 0; j < 200; j++) for (let i = 0; i < 200; i++) {
      const v = px[4 * ((SIZE - 1 - j * 4) * SIZE + i * 4)];
      img.data.set([v, v, v, 255], 4 * (j * 200 + i));
    }
    ctx.putImageData(img, 0, 0);
    shots.appendChild(c);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return allOk;
}

async function main(): Promise<void> {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2');
  if (!gl) throw new Error('WebGL2 not available');
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  result.renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
  print(`renderer: ${result.renderer}`);
  const solver = new SpectralWorker();
  const square = rectangleMesh(1, 1, 54, 54);
  const gww = gwwMesh('A', 28);
  const solve = async (m: Mesh) => {
    const s = await solver.solve(m, { nev: 40 });
    return makeDrumData(s.values, s.modes, s.nVertices);
  };
  const sq = await solve(square);
  const ga = await solve(gww);
  solver.terminate();
  let ok = readback(gl, 'square', square, sq);
  ok = readback(gl, 'gwwA', gww, ga) && ok;
  ok = nodal(gl, square, sq, document.getElementById('shots')!) && ok;
  result.ok = ok;
  print(ok ? '\nALL PASS' : '\nSOME CHECKS FAILED');
}

main()
  .catch((err) => {
    result.error = String(err);
    print(`ERROR ${String(err)}`);
  })
  .finally(() => {
    result.done = true;
  });
