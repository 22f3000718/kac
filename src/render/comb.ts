import { compileProgram, uniforms } from './gl';
import { TONEMAP } from './shaders';

// The spectrum strip's lines: one vertical line per mode in the current viewport, drawn additively as light (above 1
// it blooms in the HDR pipeline). lines[4i..4i+3] = (x in 0..1, length in 0..1 of the plot height, intensity,
// direction +1 up / -1 down); every line starts at the baseline (0..1 from the bottom).

export const MAX_LINES = 128;

const VS = /* glsl */ `#version 300 es
precision highp float;
uniform vec4 uLines[${MAX_LINES}];
uniform vec2 uSize; // viewport, px
uniform float uBase;
uniform float uWidth; // px
out float vAcross; // px from the line's centre
out float vAlong; // 0 at the baseline, 1 at the tip
flat out float vI;
void main() {
  vec4 l = uLines[gl_InstanceID];
  float sx = (gl_VertexID & 1) == 0 ? -1.0 : 1.0;
  float sy = float((gl_VertexID >> 1) & 1);
  float half_ = 0.5 * uWidth + 1.0;
  vAcross = sx * half_;
  vAlong = sy;
  vI = l.z;
  float x = l.x * uSize.x + vAcross;
  float y = (uBase + l.w * sy * l.y) * uSize.y;
  gl_Position = vec4(x / uSize.x * 2.0 - 1.0, y / uSize.y * 2.0 - 1.0, 0.0, 1.0);
}
`;

const FS = /* glsl */ `#version 300 es
precision highp float;
in float vAcross;
in float vAlong;
flat in float vI;
uniform float uWidth;
uniform vec3 uColor;
uniform int uOutput;
out vec4 outColor;
${TONEMAP}
void main() {
  float a = 1.0 - smoothstep(0.5 * uWidth - 0.5, 0.5 * uWidth + 0.5, abs(vAcross));
  vec3 c = uColor * vI * a * (1.0 - 0.45 * vAlong);
  if (uOutput == 1) c = srgbEncode(acesFilmic(c));
  outColor = vec4(c, 0.0);
}
`;

const cache = new WeakMap<WebGL2RenderingContext, { p: WebGLProgram; u: Record<string, WebGLUniformLocation>; vao: WebGLVertexArrayObject }>();

function programOf(gl: WebGL2RenderingContext) {
  let c = cache.get(gl);
  if (!c) {
    const p = compileProgram(gl, VS, FS);
    c = { p, u: uniforms(gl, p), vao: gl.createVertexArray()! };
    cache.set(gl, c);
  }
  return c;
}

export function prepareComb(gl: WebGL2RenderingContext): void {
  programOf(gl);
}

// Draws `count` lines into the current viewport of size (w, h) px.
export function drawComb(gl: WebGL2RenderingContext, lines: Float32Array, count: number, w: number, h: number, base: number, width: number, color: [number, number, number], output: 0 | 1): void {
  if (count <= 0) return;
  const c = programOf(gl);
  gl.useProgram(c.p);
  gl.uniform4fv(c.u.uLines, lines, 0, 4 * MAX_LINES);
  gl.uniform2f(c.u.uSize, w, h);
  gl.uniform1f(c.u.uBase, base);
  gl.uniform1f(c.u.uWidth, width);
  gl.uniform3f(c.u.uColor, ...color);
  gl.uniform1i(c.u.uOutput, output);
  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  gl.bindVertexArray(c.vao);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, Math.min(count, MAX_LINES));
  gl.bindVertexArray(null);
  gl.disable(gl.BLEND);
  gl.enable(gl.DEPTH_TEST);
}
