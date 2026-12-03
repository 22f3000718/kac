import { TONEMAP } from './shaders';

// Post-processing for the HDR pipeline (post.ts). Bloom follows Jimenez, "Next Generation Post Processing in Call of
// Duty: Advanced Warfare" (SIGGRAPH 2014): a 13-tap downsample chain (Karis-averaged, soft-knee threshold on the first
// level) and a 3x3 tent upsample added back level by level.

export const FULLSCREEN_VS = /* glsl */ `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

export const DOWNSAMPLE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSrc;
uniform vec2 uTexel; // 1 / source size
uniform int uFirst; // 1: Karis average and threshold (first level only)
uniform vec3 uKnee; // threshold, knee, 1 / (4 knee)
out vec4 outColor;

vec3 tap(float x, float y) { return texture(uSrc, vUv + uTexel * vec2(x, y)).rgb; }
float karis(vec3 c) { return 1.0 / (1.0 + max(c.r, max(c.g, c.b))); }
vec3 threshold(vec3 c) {
  float br = max(c.r, max(c.g, c.b));
  float rq = clamp(br - uKnee.x + uKnee.y, 0.0, 2.0 * uKnee.y);
  rq = rq * rq * uKnee.z;
  return c * max(rq, br - uKnee.x) / max(br, 1e-5);
}

void main() {
  vec3 a = tap(-2.0, 2.0), b = tap(0.0, 2.0), c = tap(2.0, 2.0);
  vec3 d = tap(-2.0, 0.0), e = tap(0.0, 0.0), f = tap(2.0, 0.0);
  vec3 g = tap(-2.0, -2.0), h = tap(0.0, -2.0), i = tap(2.0, -2.0);
  vec3 j = tap(-1.0, 1.0), k = tap(1.0, 1.0), l = tap(-1.0, -1.0), m = tap(1.0, -1.0);
  vec3 o;
  if (uFirst == 1) {
    // Five overlapping boxes, each weighted by 1 / (1 + luma): one bright pixel cannot flicker the whole bloom.
    vec3 g0 = (j + k + l + m) * 0.25, g1 = (a + b + d + e) * 0.25, g2 = (b + c + e + f) * 0.25, g3 = (d + e + g + h) * 0.25, g4 = (e + f + h + i) * 0.25;
    float w0 = 0.5 * karis(g0), w1 = 0.125 * karis(g1), w2 = 0.125 * karis(g2), w3 = 0.125 * karis(g3), w4 = 0.125 * karis(g4);
    o = threshold((g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4));
  } else {
    o = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  }
  outColor = vec4(o, 1.0);
}
`;

export const UPSAMPLE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSrc;
uniform vec2 uTexel; // 1 / source size
uniform float uRadius;
out vec4 outColor;
vec3 tap(float x, float y) { return texture(uSrc, vUv + uTexel * uRadius * vec2(x, y)).rgb; }
void main() {
  vec3 s = tap(0.0, 0.0) * 4.0;
  s += (tap(0.0, 1.0) + tap(-1.0, 0.0) + tap(1.0, 0.0) + tap(0.0, -1.0)) * 2.0;
  s += tap(-1.0, 1.0) + tap(1.0, 1.0) + tap(-1.0, -1.0) + tap(1.0, -1.0);
  outColor = vec4(s / 16.0, 1.0);
}
`;

// Scene (premultiplied, alpha = coverage) plus bloom, ACES, sRGB; then the background gradient where nothing was
// drawn, a soft vignette, film grain and triangular dither of one 8-bit step against banding on the dark gradients.
export const COMPOSITE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uBloomStrength; // 0: no bloom
uniform vec2 uRes; // px
uniform float uTime; // s, drives the grain; constant under reduced motion
uniform float uGrain;
out vec4 outColor;
${TONEMAP}
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
void main() {
  vec4 s = texture(uScene, vUv);
  vec3 hdr = s.rgb;
  if (uBloomStrength > 0.0) hdr += uBloomStrength * texture(uBloom, vUv).rgb;
  vec3 c = srgbEncode(acesFilmic(hdr));
  vec2 q = (vUv - 0.5) * vec2(uRes.x / uRes.y, 1.0);
  vec3 bg = mix(vec3(0.030, 0.042, 0.066), vec3(0.012, 0.016, 0.026), smoothstep(0.0, 0.9, length(q - vec2(0.0, 0.08))));
  c += bg * (1.0 - clamp(s.a, 0.0, 1.0));
  c *= 1.0 - 0.28 * smoothstep(0.35, 1.05, length(q));
  vec2 px = vUv * uRes;
  c += uGrain * (hash(px + fract(uTime * 7.31) * 517.0) - 0.5);
  c += (hash(px * 1.37 + 11.0) + hash(px * 0.71 + 29.0) - 1.0) / 255.0;
  outColor = vec4(c, 1.0);
}
`;
