import { prepareRenderer } from '../render/drumRenderer';
import { prepareComb } from '../render/comb';
import { prepareRing } from '../render/ring';

// What the app needs from the browser: WebGL2 with RGBA32F textures (the eigenmodes are stored in one and read with
// texelFetch, core WebGL2), its shaders compiling, and AudioWorklet for the synthesizer. Float render targets
// (EXT_color_buffer_float) are optional: with them the scene goes through the HDR pipeline (bloom, tone mapping),
// without them it is drawn tone-mapped straight into an 8-bit multisampled target (render/post.ts).

export type Support = { ok: true; gl: WebGL2RenderingContext } | { ok: false; reason: string };

export function checkSupport(canvas: HTMLCanvasElement): Support {
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, powerPreference: 'high-performance' });
  if (!gl) return { ok: false, reason: 'This browser or device does not provide WebGL2, which the drums are drawn with.' };
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  while (gl.getError() !== gl.NO_ERROR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array(4));
  const err = gl.getError();
  gl.deleteTexture(tex);
  if (err !== gl.NO_ERROR) return { ok: false, reason: 'This GPU cannot store 32-bit float textures, which hold the vibration modes.' };
  try {
    prepareRenderer(gl);
    prepareRing(gl);
    prepareComb(gl);
  } catch {
    return { ok: false, reason: "This GPU could not compile the drum's shaders." };
  }
  if (typeof AudioWorkletNode === 'undefined') return { ok: false, reason: 'This browser does not support AudioWorklet, which synthesizes the sound.' };
  return { ok: true, gl };
}
