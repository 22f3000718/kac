import type { DrumData } from '../audio/dsp/modal';
import type { Mesh } from '../spectral/mesh';
import { compileProgram, uniforms, type Mat4 } from './gl';
import { packModes, type ModePack } from './modePack';
import { DRUM_FS, DRUM_VS, MAX_MODE_TEXELS, PROBE_FS, PROBE_VS } from './shaders';

interface Programs {
  drum: WebGLProgram;
  drumU: Record<string, WebGLUniformLocation>;
  probe: WebGLProgram;
  probeU: Record<string, WebGLUniformLocation>;
}

export const ZERO_EPS = 1e-6;

const programCache = new WeakMap<WebGL2RenderingContext, Programs>();

function programs(gl: WebGL2RenderingContext): Programs {
  let p = programCache.get(gl);
  if (!p) {
    const drum = compileProgram(gl, DRUM_VS, DRUM_FS);
    const probe = compileProgram(gl, PROBE_VS, PROBE_FS);
    p = { drum, drumU: uniforms(gl, drum), probe, probeU: uniforms(gl, probe) };
    programCache.set(gl, p);
  }
  return p;
}

export interface DrawOptions {
  height: number; // world units of z per unit displacement
  lineHalfWidth: number; // px
  lineGain: number;
  tint: number;
  debug?: boolean;
}

// One drum on the GPU: positions, triangle indices and the packed eigenvectors are uploaded once.
// Per frame only uniforms change: 4 * MAX_MODE_TEXELS coefficients for the displacement and for the nodal field.
export class DrumRenderer {
  readonly pack: ModePack;
  readonly center: [number, number];
  readonly radius: number;
  private readonly vao: WebGLVertexArrayObject;
  private readonly texture: WebGLTexture;
  private readonly corners: number;
  readonly modeMax: Float64Array; // max_v |phi_n(v)|

  constructor(
    private readonly gl: WebGL2RenderingContext,
    readonly mesh: Mesh,
    readonly data: DrumData,
  ) {
    if (data.nModes > 4 * MAX_MODE_TEXELS) throw new Error(`at most ${4 * MAX_MODE_TEXELS} modes can be drawn`);
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.pack = packModes(data.rows, data.nVertices, data.nModes, Math.min(2048, maxTex));
    programs(gl);

    const v = mesh.vertices;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < v.length; i += 2) {
      x0 = Math.min(x0, v[i]);
      x1 = Math.max(x1, v[i]);
      y0 = Math.min(y0, v[i + 1]);
      y1 = Math.max(y1, v[i + 1]);
    }
    this.center = [(x0 + x1) / 2, (y0 + y1) / 2];
    this.radius = 0.5 * Math.hypot(x1 - x0, y1 - y0);

    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const pos = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, pos);
    const t0 = mesh.triangles;
    const cornerPos = new Float32Array(2 * t0.length);
    for (let k = 0; k < t0.length; k++) cornerPos.set([v[2 * t0[k]], v[2 * t0[k] + 1]], 2 * k);
    gl.bufferData(gl.ARRAY_BUFFER, cornerPos, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const tris = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, tris);
    const t = mesh.triangles;
    const ids = new Int32Array(3 * t.length);
    for (let e = 0; e < t.length; e += 3) for (let k = 0; k < 3; k++) ids.set([t[e], t[e + 1], t[e + 2]], 3 * (e + k));
    gl.bufferData(gl.ARRAY_BUFFER, ids, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribIPointer(1, 3, gl.INT, 0, 0);
    this.corners = t.length;
    gl.bindVertexArray(null);
    this.modeMax = new Float64Array(data.nModes);
    for (let v = 0; v < data.nVertices; v++) for (let n = 0; n < data.nModes; n++) this.modeMax[n] = Math.max(this.modeMax[n], Math.abs(data.rows[v * data.nModes + n]));

    this.texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.pack.width, this.pack.height, 0, gl.RGBA, gl.FLOAT, this.pack.data);
  }

  private bindModes(u: Record<string, WebGLUniformLocation>, disp: Float32Array, field: Float32Array): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(u.uModes, 0);
    gl.uniform1i(u.uTexelsPerVertex, this.pack.texelsPerVertex);
    gl.uniform1i(u.uVerticesPerRow, this.pack.verticesPerRow);
    gl.uniform4fv(u.uDisp, disp, 0, 4 * MAX_MODE_TEXELS);
    gl.uniform4fv(u.uField, field, 0, 4 * MAX_MODE_TEXELS);
  }

  // disp, field: 4 * MAX_MODE_TEXELS coefficients each (mode n at index n, zero past nModes).
  draw(viewProj: Mat4, disp: Float32Array, field: Float32Array, o: DrawOptions): void {
    const gl = this.gl;
    const { drum, drumU: u } = programs(gl);
    gl.useProgram(drum);
    this.bindModes(u, disp, field);
    gl.uniformMatrix4fv(u.uViewProj, false, viewProj);
    gl.uniform1f(u.uHeight, o.height);
    gl.uniform1f(u.uLineHalfWidth, o.lineHalfWidth);
    gl.uniform1f(u.uLineGain, o.lineGain);
    gl.uniform1f(u.uTint, o.tint);
    gl.uniform1i(u.uDebug, o.debug ? 1 : 0);
    gl.uniform1f(u.uZeroEps, this.zeroEps(field));
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, this.corners);
    gl.bindVertexArray(null);
  }

  // Field values below 1e-6 of their largest possible size are numerical zeros (eigenvectors are stored as
  // float32, relative precision 6e-8); treating them as exact zeros keeps nodal lines that run along mesh edges whole.
  zeroEps(field: ArrayLike<number>): number {
    let s = 0;
    for (let n = 0; n < this.modeMax.length; n++) s += Math.abs(field[n]) * this.modeMax[n];
    return ZERO_EPS * s;
  }

  // Runs modalSums on the GPU for the given vertices and reads (displacement, field) back from an RGBA32F target.
  // Needs EXT_color_buffer_float.
  probe(vertices: Int32Array, disp: Float32Array, field: Float32Array): Float32Array {
    const gl = this.gl;
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('EXT_color_buffer_float not available');
    const cols = 256;
    const rows = Math.ceil(vertices.length / cols);
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, cols, rows, 0, gl.RGBA, gl.FLOAT, null);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('float framebuffer incomplete');
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    const { probe, probeU: u } = programs(gl);
    gl.useProgram(probe);
    const loc = gl.getAttribLocation(probe, 'aVertex');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribIPointer(loc, 1, gl.INT, 0, 0);
    this.bindModes(u, disp, field);
    gl.uniform1i(u.uCols, cols);
    gl.uniform2f(u.uSize, cols, rows);
    gl.viewport(0, 0, cols, rows);
    gl.disable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.POINTS, 0, vertices.length);
    const px = new Float32Array(cols * rows * 4);
    gl.readPixels(0, 0, cols, rows, gl.RGBA, gl.FLOAT, px);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
    gl.deleteTexture(tex);
    gl.deleteBuffer(buf);
    gl.deleteVertexArray(vao);
    const out = new Float32Array(2 * vertices.length);
    for (let i = 0; i < vertices.length; i++) {
      out[2 * i] = px[4 * i];
      out[2 * i + 1] = px[4 * i + 1];
    }
    return out;
  }
}
