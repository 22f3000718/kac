import { compileProgramAsync, uniforms } from './gl';
import { COMPOSITE_FS, DOWNSAMPLE_FS, FULLSCREEN_VS, UPSAMPLE_FS } from './postShaders';

// Where the app's scene is drawn each frame. begin() binds a multisampled target of the canvas's size (draw calls set
// their own viewports inside it); end() puts the result on the canvas.
//  - LdrPipeline: RGBA8 MSAA; the drum shader tone-maps itself (uOutput 1). Needs nothing beyond WebGL2.
//  - HdrPipeline: RGBA16F MSAA (EXT_color_buffer_float), resolved, bloomed, tone-mapped and finished in one pass.
export interface FrameOptions {
  bloomMips: number;
  time: number; // s
  grain: boolean;
}

export interface Pipeline {
  readonly hdr: boolean;
  readonly samples: number;
  resize(w: number, h: number): void;
  begin(): void;
  end(o: FrameOptions): void;
  dispose(): void;
}

// Clear colour of the LDR target, close to the HDR composite's background.
export const LDR_BACKGROUND: [number, number, number] = [0.016, 0.024, 0.04];

function maxSamples(gl: WebGL2RenderingContext, format: number): number {
  const s = gl.getInternalformatParameter(gl.RENDERBUFFER, format, gl.SAMPLES) as Int32Array | null;
  return Math.min(4, s && s.length ? s[0] : 0);
}

class MsaaTarget {
  readonly fb: WebGLFramebuffer;
  private readonly color: WebGLRenderbuffer;
  private readonly depth: WebGLRenderbuffer;
  w = 0;
  h = 0;
  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly format: number,
    readonly samples: number,
  ) {
    this.fb = gl.createFramebuffer()!;
    this.color = gl.createRenderbuffer()!;
    this.depth = gl.createRenderbuffer()!;
  }
  resize(w: number, h: number): void {
    if (w === this.w && h === this.h) return;
    const gl = this.gl;
    this.w = w;
    this.h = h;
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.color);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, this.format, w, h);
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.depth);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, this.samples, gl.DEPTH_COMPONENT24, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.color);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.depth);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`render target incomplete (0x${status.toString(16)})`);
  }
  begin(clear: [number, number, number, number]): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    gl.viewport(0, 0, this.w, this.h);
    gl.clearColor(...clear);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
  }
  dispose(): void {
    this.gl.deleteFramebuffer(this.fb);
    this.gl.deleteRenderbuffer(this.color);
    this.gl.deleteRenderbuffer(this.depth);
  }
}

export class LdrPipeline implements Pipeline {
  readonly hdr = false;
  readonly samples: number;
  private readonly target: MsaaTarget;
  constructor(private readonly gl: WebGL2RenderingContext) {
    this.samples = maxSamples(gl, gl.RGBA8);
    this.target = new MsaaTarget(gl, gl.RGBA8, this.samples);
  }
  resize(w: number, h: number): void {
    this.target.resize(w, h);
  }
  begin(): void {
    this.target.begin([...LDR_BACKGROUND, 1]);
  }
  end(): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.target.fb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, this.target.w, this.target.h, 0, 0, this.target.w, this.target.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  dispose(): void {
    this.target.dispose();
  }
}

interface Tex {
  tex: WebGLTexture;
  fb: WebGLFramebuffer;
  w: number;
  h: number;
}

const MIPS = 5;
// Bloom: what starts to glow (linear radiance), and how strongly the sum of all levels is added back.
const THRESHOLD = 1.0;
const KNEE = 0.6;
const STRENGTH = 0.22;

type Programs = { down: WebGLProgram; up: WebGLProgram; comp: WebGLProgram };

export class HdrPipeline implements Pipeline {
  readonly hdr = true;
  readonly samples: number;
  private readonly target: MsaaTarget;
  private scene: Tex | null = null;
  private mips: Tex[] = [];
  private readonly vao: WebGLVertexArrayObject;
  private readonly u: { down: Record<string, WebGLUniformLocation>; up: Record<string, WebGLUniformLocation>; comp: Record<string, WebGLUniformLocation> };

  // Compiles in the background (KHR_parallel_shader_compile): poll ready() once a frame, then create(). Null when float
  // render targets are not available.
  static prepare(gl: WebGL2RenderingContext): { ready(): boolean; create(): HdrPipeline } | null {
    if (!gl.getExtension('EXT_color_buffer_float')) return null;
    const jobs = { down: compileProgramAsync(gl, FULLSCREEN_VS, DOWNSAMPLE_FS), up: compileProgramAsync(gl, FULLSCREEN_VS, UPSAMPLE_FS), comp: compileProgramAsync(gl, FULLSCREEN_VS, COMPOSITE_FS) };
    return {
      ready: () => jobs.down.done() && jobs.up.done() && jobs.comp.done(),
      create: () => new HdrPipeline(gl, { down: jobs.down.finish(), up: jobs.up.finish(), comp: jobs.comp.finish() }),
    };
  }

  private constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly p: Programs,
  ) {
    this.samples = maxSamples(gl, gl.RGBA16F);
    this.target = new MsaaTarget(gl, gl.RGBA16F, this.samples);
    this.vao = gl.createVertexArray()!;
    this.u = { down: uniforms(gl, p.down), up: uniforms(gl, p.up), comp: uniforms(gl, p.comp) };
  }

  private texture(w: number, h: number): Tex {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`float target incomplete (0x${status.toString(16)})`);
    return { tex, fb, w, h };
  }

  private free(t: Tex | null): void {
    if (!t) return;
    this.gl.deleteTexture(t.tex);
    this.gl.deleteFramebuffer(t.fb);
  }

  resize(w: number, h: number): void {
    if (this.scene && this.scene.w === w && this.scene.h === h) return;
    this.target.resize(w, h);
    this.free(this.scene);
    for (const m of this.mips) this.free(m);
    this.scene = this.texture(w, h);
    this.mips = [];
    let mw = w, mh = h;
    for (let i = 0; i < MIPS; i++) {
      mw = Math.max(1, mw >> 1);
      mh = Math.max(1, mh >> 1);
      this.mips.push(this.texture(mw, mh));
    }
  }

  begin(): void {
    // Transparent clear: the composite draws the background where alpha (coverage) is below 1.
    this.target.begin([0, 0, 0, 0]);
  }

  private pass(prog: WebGLProgram, dst: Tex | null, w: number, h: number, src: Tex): void {
    const gl = this.gl;
    gl.useProgram(prog);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fb : null);
    gl.viewport(0, 0, w, h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  end(o: FrameOptions): void {
    const gl = this.gl;
    const scene = this.scene!;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.target.fb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, scene.fb);
    gl.blitFramebuffer(0, 0, scene.w, scene.h, 0, 0, scene.w, scene.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.vao);
    const n = Math.min(o.bloomMips, MIPS);
    if (n > 0) {
      const d = this.u.down;
      gl.useProgram(this.p.down);
      gl.uniform1i(d.uSrc, 0);
      gl.uniform3f(d.uKnee, THRESHOLD, KNEE, 1 / (4 * KNEE));
      let src = scene;
      for (let i = 0; i < n; i++) {
        gl.useProgram(this.p.down);
        gl.uniform2f(d.uTexel, 1 / src.w, 1 / src.h);
        gl.uniform1i(d.uFirst, i === 0 ? 1 : 0);
        this.pass(this.p.down, this.mips[i], this.mips[i].w, this.mips[i].h, src);
        src = this.mips[i];
      }
      const u = this.u.up;
      gl.useProgram(this.p.up);
      gl.uniform1i(u.uSrc, 0);
      gl.uniform1f(u.uRadius, 1);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      for (let i = n - 1; i > 0; i--) {
        gl.useProgram(this.p.up);
        gl.uniform2f(u.uTexel, 1 / this.mips[i].w, 1 / this.mips[i].h);
        this.pass(this.p.up, this.mips[i - 1], this.mips[i - 1].w, this.mips[i - 1].h, this.mips[i]);
      }
      gl.disable(gl.BLEND);
    }
    const c = this.u.comp;
    gl.useProgram(this.p.comp);
    gl.uniform1i(c.uScene, 0);
    gl.uniform1i(c.uBloom, 1);
    gl.uniform1f(c.uBloomStrength, n > 0 ? STRENGTH : 0);
    gl.uniform2f(c.uRes, scene.w, scene.h);
    gl.uniform1f(c.uTime, o.time);
    gl.uniform1f(c.uGrain, o.grain ? 0.018 : 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.mips[0].tex);
    this.pass(this.p.comp, null, scene.w, scene.h, scene);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    this.target.dispose();
    this.free(this.scene);
    for (const m of this.mips) this.free(m);
    this.gl.deleteVertexArray(this.vao);
  }
}
