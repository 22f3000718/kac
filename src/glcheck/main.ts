import { makeDrumData, type DrumData } from '../audio/dsp/modal';
import { PointLocator } from '../geom/locator';
import { p1ZeroSet } from '../geom/nodal';
import { DrumRenderer } from '../render/drumRenderer';
import { ortho } from '../render/gl';
import { MAX_MODE_TEXELS } from '../render/shaders';
import { SpectralWorker } from '../spectral/client';
import { boundaryEdges, boundaryVertexMask, type Mesh } from '../spectral/mesh';
import { gwwMesh } from '../spectral/meshgen/gww';
import { rectangleMesh } from '../spectral/meshgen/rectangle';
import { mulberry32 } from '../spectral/rng';
import { VisualVoices } from '../visual/voices';

const NC = 4 * MAX_MODE_TEXELS;
const SIZE = 800;
const MARGIN = 40;
const result: { done: boolean; ok: boolean; error: string; renderer: string; readback: unknown[]; nodal: unknown[]; rim: unknown[] } = {
  done: false,
  ok: false,
  error: '',
  renderer: '',
  readback: [],
  nodal: [],
  rim: [],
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

interface LineStats {
  litCount: number;
  worstPixel: number; // px from a lit pixel centre to the nearest reference segment
  worstGap: number; // px from a point of a reference segment to the nearest lit pixel centre
  gaps: number; // reference samples more than 1 px from any lit pixel
  gapVertexDist: number; // for those, the largest distance to a mesh vertex
  length: number;
}

// Lit pixels (red >= 128) of an SIZE x SIZE readback against reference segments in pixel units, both ways.
function compareLines(px: Uint8Array, seg: Float64Array, vertexPx: Float64Array): LineStats {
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
  const st: LineStats = { litCount: 0, worstPixel: 0, worstGap: 0, gaps: 0, gapVertexDist: 0, length: 0 };
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      if (!lit(i, j)) continue;
      st.litCount++;
      st.worstPixel = Math.max(st.worstPixel, distToSeg(i + 0.5, j + 0.5));
    }
  }
  for (let s = 0; s < seg.length; s += 4) {
    const L = Math.hypot(seg[s + 2] - seg[s], seg[s + 3] - seg[s + 1]);
    st.length += L;
    const steps = Math.max(1, Math.ceil(L / 0.25));
    for (let k = 0; k <= steps; k++) {
      const x = seg[s] + ((seg[s + 2] - seg[s]) * k) / steps;
      const y = seg[s + 1] + ((seg[s + 3] - seg[s + 1]) * k) / steps;
      let best = Infinity;
      for (let j = Math.floor(y) - 2; j <= Math.floor(y) + 2; j++) for (let i = Math.floor(x) - 2; i <= Math.floor(x) + 2; i++) if (lit(i, j)) best = Math.min(best, Math.hypot(i + 0.5 - x, j + 0.5 - y));
      st.worstGap = Math.max(st.worstGap, best);
      if (best > 1) {
        st.gaps++;
        let near = Infinity;
        for (let q = 0; q < vertexPx.length; q += 2) near = Math.min(near, Math.hypot(vertexPx[q] - x, vertexPx[q + 1] - y));
        st.gapVertexDist = Math.max(st.gapVertexDist, near);
      }
    }
  }
  return st;
}

function boundarySegments(mesh: Mesh): Float64Array {
  const be = boundaryEdges(mesh);
  const seg = new Float64Array(2 * be.length);
  for (let i = 0; i < be.length; i++) seg.set([mesh.vertices[2 * be[i]], mesh.vertices[2 * be[i] + 1]], 2 * i);
  return seg;
}

function segmentsLength(seg: Float64Array): number {
  let L = 0;
  for (let s = 0; s < seg.length; s += 4) L += Math.hypot(seg[s + 2] - seg[s], seg[s + 3] - seg[s + 1]);
  return L;
}

// World -> pixel map that fits the mesh bounding box into the target with MARGIN px to spare, and its ortho matrix.
function fit(mesh: Mesh) {
  const v = mesh.vertices;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < v.length; i += 2) {
    x0 = Math.min(x0, v[i]);
    x1 = Math.max(x1, v[i]);
    y0 = Math.min(y0, v[i + 1]);
    y1 = Math.max(y1, v[i + 1]);
  }
  const S = (SIZE - 2 * MARGIN) / Math.max(x1 - x0, y1 - y0);
  const ox = MARGIN - x0 * S;
  const oy = MARGIN - y0 * S;
  const vp = ortho(-ox / S, (SIZE - ox) / S, -oy / S, (SIZE - oy) / S, -1, 1);
  const toPx = (c: ArrayLike<number>) => Float64Array.from(c, (x, i) => (i % 2 === 0 ? ox + x * S : oy + x * S));
  return { vp, toPx };
}

function target(gl: WebGL2RenderingContext) {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, SIZE, SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  const fb = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const px = new Uint8Array(SIZE * SIZE * 4);
  const begin = () => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.viewport(0, 0, SIZE, SIZE);
    gl.disable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  };
  const read = () => {
    gl.readPixels(0, 0, SIZE, SIZE, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return px;
  };
  return { begin, read };
}

function thumbnail(px: Uint8Array, shots: HTMLElement): void {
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

// Renders the static nodal pattern of modes 1..10 top-down into an 800 x 800 RGBA8 target, with the rim pass on top as
// on screen, and compares the lit pixels with the CPU zero set of the same P1 eigenvector (Dirichlet zeros dropped, as
// the shader drops them) together with the boundary edges, both ways: every lit pixel centre within 1 px of a segment,
// and every point of every segment near a lit pixel centre.
function nodal(gl: WebGL2RenderingContext, mesh: Mesh, data: DrumData, shots: HTMLElement): boolean {
  const r = new DrumRenderer(gl, mesh, data);
  const { vp, toPx } = fit(mesh);
  const tgt = target(gl);
  const bnd = boundaryVertexMask(mesh);
  const vertexPx = toPx(mesh.vertices);
  const rimSeg = boundarySegments(mesh);
  let allOk = true;
  for (let n = 0; n < 10; n++) {
    const field = new Float32Array(NC);
    field[n] = 1;
    tgt.begin();
    r.draw(vp, new Float32Array(NC), field, { height: 0, lineHalfWidth: 0.75, lineGain: 1, tint: 0, debug: true });
    r.drawRim(vp, { viewport: [SIZE, SIZE], halfWidth: 0.75, color: [1, 1, 1], debug: true });
    const px = tgt.read();
    const eps = r.zeroEps(field);
    const vals = Float64Array.from({ length: data.nVertices }, (_, v) => {
      const x = data.rows[v * data.nModes + n];
      return Math.abs(x) < eps ? 0 : x;
    });
    const zs = p1ZeroSet(mesh, vals, bnd);
    const both = new Float64Array(zs.length + rimSeg.length);
    both.set(zs);
    both.set(rimSeg, zs.length);
    const st = compareLines(px, toPx(both), vertexPx);
    const nodalLength = segmentsLength(toPx(zs));
    // Done-when: every lit pixel within 1 px of the P1 zero set. Coverage (no part of the zero set left undrawn) is an
    // extra check with its own bound: lines are drawn per triangle, so where the zero set passes a fraction of a pixel
    // from a mesh vertex, fan triangles without a sign change leave a notch of up to about 1.5 px.
    const ok = st.litCount > 0 && st.worstPixel <= 1 && st.worstGap <= 1.5;
    allOk &&= ok;
    result.nodal.push({ mode: n + 1, ...st, ok });
    const gapNote = st.gaps ? ` (${st.gaps} samples over 1 px, all within ${st.gapVertexDist.toFixed(2)} px of a mesh vertex)` : '';
    print(`${ok ? 'PASS' : 'FAIL'} nodal mode ${String(n + 1).padStart(2)}: ${st.litCount} lit px, P1 zero set ${nodalLength.toFixed(0)} px long + rim, worst lit-pixel distance ${st.worstPixel.toFixed(3)} px, worst segment-to-lit-pixel gap ${st.worstGap.toFixed(3)} px${gapNote}`);
    thumbnail(px, shots);
  }
  return allOk;
}

// The rim pass alone against the mesh boundary edges: every lit pixel within 1 px of the boundary, and every point of
// the boundary within 1 px of a lit pixel (segments carry round-ish caps, so corners are covered).
function rim(gl: WebGL2RenderingContext, name: string, mesh: Mesh, data: DrumData, shots: HTMLElement): boolean {
  const r = new DrumRenderer(gl, mesh, data);
  const { vp, toPx } = fit(mesh);
  const tgt = target(gl);
  tgt.begin();
  r.drawRim(vp, { viewport: [SIZE, SIZE], halfWidth: 0.75, color: [1, 1, 1], debug: true });
  const px = tgt.read();
  const seg = boundarySegments(mesh);
  const st = compareLines(px, toPx(seg), toPx(mesh.vertices));
  const ok = st.litCount > 0 && st.worstPixel <= 1 && st.worstGap <= 1;
  result.rim.push({ name, edges: seg.length / 4, ...st, ok });
  print(`${ok ? 'PASS' : 'FAIL'} rim ${name}: ${seg.length / 4} boundary edges (${st.length.toFixed(0)} px), ${st.litCount} lit px, worst lit-pixel distance ${st.worstPixel.toFixed(3)} px, worst boundary-to-lit-pixel gap ${st.worstGap.toFixed(3)} px`);
  thumbnail(px, shots);
  return ok;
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
  const shots = document.getElementById('shots')!;
  ok = nodal(gl, square, sq, shots) && ok;
  ok = rim(gl, 'square', square, sq, shots) && ok;
  ok = rim(gl, 'gwwA', gww, ga, shots) && ok;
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
