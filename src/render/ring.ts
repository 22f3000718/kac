import { compileProgram, uniforms, type Mat4 } from './gl';
import { RING_FS, RING_VS } from './shaders';

const cache = new WeakMap<WebGL2RenderingContext, { p: WebGLProgram; u: Record<string, WebGLUniformLocation>; vao: WebGLVertexArrayObject }>();

// A decorative glow ring on the plane z = 0 at (x, y), radius in world units, width in pixels, colour as radiance
// (above 1 it blooms in the HDR pipeline). Added on top of what is drawn, ignoring depth.
function programOf(gl: WebGL2RenderingContext) {
  let c = cache.get(gl);
  if (!c) {
    const p = compileProgram(gl, RING_VS, RING_FS);
    c = { p, u: uniforms(gl, p), vao: gl.createVertexArray()! };
    cache.set(gl, c);
  }
  return c;
}

export function prepareRing(gl: WebGL2RenderingContext): void {
  programOf(gl);
}

export function drawRing(gl: WebGL2RenderingContext, vp: Mat4, x: number, y: number, radius: number, width: number, color: [number, number, number], output: 0 | 1): void {
  const c = programOf(gl);
  gl.useProgram(c.p);
  gl.uniformMatrix4fv(c.u.uViewProj, false, vp);
  gl.uniform2f(c.u.uCenter, x, y);
  gl.uniform1f(c.u.uRadius, radius);
  gl.uniform1f(c.u.uWidth, width);
  gl.uniform3f(c.u.uColor, ...color);
  gl.uniform1i(c.u.uOutput, output);
  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  gl.bindVertexArray(c.vao);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.bindVertexArray(null);
  gl.disable(gl.BLEND);
  gl.enable(gl.DEPTH_TEST);
}
