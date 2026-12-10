// GLSL for the drum. MODAL_SUMS is shared by the display shader and the readback probe, so the probe tests
// exactly the code that draws.

export const MAX_MODE_TEXELS = 16; // 64 modes

const MODAL_SUMS = /* glsl */ `
uniform highp sampler2D uModes;
uniform int uTexelsPerVertex;
uniform int uVerticesPerRow;
uniform vec4 uDisp[${MAX_MODE_TEXELS}];
uniform vec4 uField[${MAX_MODE_TEXELS}];

// (displacement, nodal field) at mesh vertex v: sum_n c_n phi_n(v), phi read from the packed mode texture.
vec2 modalSums(int v) {
  ivec2 base = ivec2((v % uVerticesPerRow) * uTexelsPerVertex, v / uVerticesPerRow);
  vec2 s = vec2(0.0);
  for (int g = 0; g < ${MAX_MODE_TEXELS}; g++) {
    if (g >= uTexelsPerVertex) break;
    vec4 phi = texelFetch(uModes, base + ivec2(g, 0), 0);
    s += vec2(dot(phi, uDisp[g]), dot(phi, uField[g]));
  }
  return s;
}
`;

// ACES filmic tone map (the Narkowicz/Hill fit as used by three.js) and sRGB encoding, shared by the drum shader's
// LDR output and the post-processing composite.
export const TONEMAP = /* glsl */ `
vec3 acesFilmic(vec3 c) {
  const mat3 IN = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 OUT = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  vec3 v = IN * (c / 0.6);
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(OUT * (a / b), 0.0, 1.0);
}
vec3 srgbEncode(vec3 c) {
  return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
`;

// Drawn without indices: corner k of triangle e is vertex 3e + k, and every corner carries the triangle's three
// mesh vertex ids, so the fragment shader gets all three field values (flat) plus barycentrics.
// uGradX, uGradY hold recovered vertex gradients of the modes (vertexGradients.ts), packed like uModes; they only
// shade (smooth normals). Displacement and nodal lines use the exact P1 values.
export const DRUM_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
${MODAL_SUMS}
uniform highp sampler2D uGradX;
uniform highp sampler2D uGradY;
uniform mat4 uViewProj;
uniform float uHeight;
uniform float uZeroEps; // |field| below this is treated as exactly zero (numerical zeros of the eigenvectors)
layout(location = 0) in vec2 aPos;
layout(location = 1) in ivec3 aTri;
layout(location = 2) in int aBnd; // bit k set: vertex k of this triangle lies on the boundary
out vec3 vWorld;
out vec3 vBary;
out float vDisp;
out vec2 vSlope; // gradient of the drawn height z = uHeight * displacement
flat out vec3 vVals;
flat out int vBnd;

vec2 gradSums(int v) {
  ivec2 base = ivec2((v % uVerticesPerRow) * uTexelsPerVertex, v / uVerticesPerRow);
  vec2 s = vec2(0.0);
  for (int g = 0; g < ${MAX_MODE_TEXELS}; g++) {
    if (g >= uTexelsPerVertex) break;
    s += vec2(dot(texelFetch(uGradX, base + ivec2(g, 0), 0), uDisp[g]), dot(texelFetch(uGradY, base + ivec2(g, 0), 0), uDisp[g]));
  }
  return s;
}

void main() {
  vBnd = aBnd;
  int corner = gl_VertexID % 3;
  vec2 sa = modalSums(aTri.x);
  vec2 sb = modalSums(aTri.y);
  vec2 sc = modalSums(aTri.z);
  vec3 vals = vec3(sa.y, sb.y, sc.y);
  vVals = mix(vals, vec3(0.0), lessThan(abs(vals), vec3(uZeroEps)));
  vDisp = corner == 0 ? sa.x : corner == 1 ? sb.x : sc.x;
  vBary = corner == 0 ? vec3(1.0, 0.0, 0.0) : corner == 1 ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0);
  vSlope = uHeight * gradSums(corner == 0 ? aTri.x : corner == 1 ? aTri.y : aTri.z);
  vWorld = vec3(aPos, uHeight * vDisp);
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}
`;

export const DRUM_FS = /* glsl */ `#version 300 es
precision highp float;
in vec3 vWorld;
in vec3 vBary;
in float vDisp;
in vec2 vSlope;
flat in vec3 vVals;
flat in int vBnd;
uniform float uLineHalfWidth; // px
uniform float uLineGain;
uniform float uTint; // displacement -> colour scale
uniform int uDebug; // 1: write nodal-line coverage to red only
uniform int uOutput; // 0: linear HDR for the post-processing pipeline; 1: tone-mapped sRGB
uniform vec3 uEye; // camera position, world units
uniform float uEmissive; // nodal-line radiance, linear (above 1 it blooms)
uniform float uContours; // strength of the faint iso-height lines
uniform vec4 uFlood; // (x, y, radius, edge width) in world units: the membrane floods in from (x, y); radius < 0: off
uniform float uFade; // overall opacity (intro fade-up), premultiplied output
out vec4 outColor;
${TONEMAP}

// A soft studio environment: dark floor, cool graded sky, one broad key softbox and a faint warm kicker.
vec3 environment(vec3 r) {
  vec3 c = mix(vec3(0.004, 0.006, 0.010), vec3(0.035, 0.060, 0.110), smoothstep(-0.3, 1.0, r.z));
  c += vec3(1.4, 1.55, 1.8) * pow(max(dot(r, normalize(vec3(-0.45, -0.55, 0.70))), 0.0), 24.0);
  c += vec3(0.30, 0.14, 0.05) * pow(max(dot(r, normalize(vec3(0.75, 0.35, 0.30))), 0.0), 6.0);
  return c;
}

// Screen-space distance (px) from this fragment to the zero set of the P1 field on this triangle. The zero set is
// built exactly as on the CPU (p1ZeroSet): edge sign changes and zero vertices, a segment iff there are two points.
// A single zero vertex is a point of the zero set (an end of segments in neighbouring triangles), so it is kept too:
// otherwise the line would be cut at vertices by the triangles of the fan that do not contain a segment.
// Parts made only of boundary vertices are zero by the Dirichlet condition, not nodal lines: skipped (the rim pass
// draws the boundary), as p1ZeroSet does with its boundary mask.
// Barycentric offsets map to pixels through the screen derivatives B = [dFdx(b), dFdy(b)]: s = (B^T B)^-1 B^T db.
float zeroSetDistance(vec3 bx, vec3 by) {
  vec3 e[3] = vec3[3](vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
  vec3 pts[3];
  int k = 0;
  int forced = 0;
  for (int i = 0; i < 3; i++) {
    int j = (i + 1) % 3;
    float fi = vVals[i];
    float fj = vVals[j];
    if (fi == 0.0) {
      pts[k++] = e[i];
      if ((vBnd & (1 << i)) != 0) forced++;
    }
    if ((fi < 0.0 && fj > 0.0) || (fi > 0.0 && fj < 0.0)) pts[k++] = mix(e[i], e[j], fi / (fi - fj));
  }
  if (k == 0 || k == 3 || forced == k) return 1e9;
  float xx = dot(bx, bx), xy = dot(bx, by), yy = dot(by, by);
  float det = xx * yy - xy * xy;
  if (det <= 0.0) return 1e9;
  mat2 inv = mat2(yy, -xy, -xy, xx) / det;
  vec3 d1 = pts[0] - vBary;
  vec2 s1 = inv * vec2(dot(bx, d1), dot(by, d1));
  if (k == 1) return length(s1);
  vec3 d2 = pts[1] - vBary;
  vec2 s2 = inv * vec2(dot(bx, d2), dot(by, d2));
  vec2 seg = s2 - s1;
  float L = dot(seg, seg);
  float t = L > 0.0 ? clamp(-dot(s1, seg) / L, 0.0, 1.0) : 0.0;
  return length(s1 + t * seg);
}

void main() {
  vec3 bx = dFdx(vBary);
  vec3 by = dFdy(vBary);
  float d = zeroSetDistance(bx, by);
  float core = 1.0 - smoothstep(uLineHalfWidth - 0.5, uLineHalfWidth + 0.5, d);
  if (uDebug == 1) {
    outColor = vec4(core, 0.0, 0.0, 1.0);
    return;
  }
  // Dark glossy lacquer. Smooth normal from the recovered slope; V from the eye.
  vec3 N = normalize(vec3(-vSlope, 1.0));
  vec3 V = normalize(uEye - vWorld);
  if (dot(N, V) < 0.0) N = -N;
  float nv = max(dot(N, V), 1e-3);
  float t = clamp(vDisp * uTint, -1.0, 1.0);
  float tp = max(t, 0.0), tn = max(-t, 0.0);
  vec3 warm = vec3(1.0, 0.30, 0.05);
  vec3 cool = vec3(0.03, 0.50, 1.45);
  vec3 tintCol = warm * tp + cool * tn;
  vec3 albedo = vec3(0.012, 0.016, 0.026) + 0.5 * tintCol * (0.35 + 0.65 * max(tp, tn));
  vec3 L = normalize(vec3(-0.45, -0.55, 0.70));
  float ndl = max(dot(N, L), 0.0);
  vec3 H = normalize(L + V);
  float fres = 0.04 + 0.96 * pow(1.0 - nv, 5.0);
  vec3 col = albedo * (0.22 + 0.95 * ndl);
  col += 0.22 * tintCol * max(tp, tn); // the crests and troughs carry a little light of their own
  // Reflection: the environment by Fresnel plus a broad key highlight, rolled off with x / (1 + x) so it stays below
  // the bloom range. A steep crest facing the light reads as sheen, not as a blown-out white blob.
  vec3 spec = fres * environment(reflect(-V, N)) + (0.12 + 0.5 * fres) * 0.9 * pow(max(dot(N, H), 0.0), 90.0) * vec3(1.0, 0.98, 0.95);
  col += 0.45 * spec / (1.0 + spec);
  col += vec3(0.10, 0.24, 0.55) * 0.35 * pow(1.0 - nv, 3.0); // Fresnel rim light
  // Faint iso-height lines at |t| = 0.2, 0.4, ... (t = 0 is the nodal set, drawn exactly below).
  float tc = t * 5.0;
  float fw = max(fwidth(tc), 1e-4);
  float iso = 1.0 - smoothstep(0.6, 1.4, abs(fract(tc + 0.5) - 0.5) / fw);
  col += uContours * iso * step(0.5, abs(tc)) * (0.012 + 0.05 * tintCol);
  // Nodal lines are emissive: in the HDR pipeline they exceed 1 and bloom; there is no shader halo, which would be cut
  // at triangle edges (the distance is only defined inside triangles that carry part of the zero set).
  col += uLineGain * core * vec3(0.10, 0.72, 1.0) * uEmissive;
  float a = uFade;
  if (uFlood.z >= 0.0) {
    float dd = length(vWorld.xy - uFlood.xy);
    a *= 1.0 - smoothstep(uFlood.z - uFlood.w, uFlood.z, dd);
    col += vec3(0.10, 0.72, 1.0) * 1.6 * exp(-abs(dd - uFlood.z) / max(uFlood.w * 0.35, 1e-4)) * step(dd, uFlood.z); // the flood's leading edge glows
  }
  if (a <= 0.003) discard;
  if (uOutput == 1) col = srgbEncode(acesFilmic(col));
  outColor = vec4(col * a, a);
}
`;

// The rim: boundary edges drawn as screen-space quads of constant pixel width, one instance per edge. Corner c of the
// strip is (end t, side s); the quad is the segment widened by halfWidth + 1 px on each side and at each end, and the
// fragment measures its distance to the segment in pixels. Boundary values are zero, so the rim lies at z = 0.
export const RIM_VS = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec2 aA;
layout(location = 1) in vec2 aB;
layout(location = 2) in vec2 aS; // arc-length parameter (0..1 around the loop) at a and b
uniform mat4 uViewProj;
uniform vec2 uViewport; // px
uniform float uHalfWidth; // px
uniform float uDepthBias; // NDC, pulls the rim in front of the membrane edge it sits on
out vec2 vLocal; // (along, across) in px from the segment start
flat out float vLen;
flat out vec2 vS;
void main() {
  vS = aS;
  float t = float(gl_VertexID & 1);
  float s = (gl_VertexID & 2) == 0 ? -1.0 : 1.0;
  vec4 ca = uViewProj * vec4(aA, 0.0, 1.0);
  vec4 cb = uViewProj * vec4(aB, 0.0, 1.0);
  vec2 pa = ca.xy / ca.w * 0.5 * uViewport;
  vec2 pb = cb.xy / cb.w * 0.5 * uViewport;
  vec2 d = pb - pa;
  float len = length(d);
  vec2 u = len > 0.0 ? d / len : vec2(1.0, 0.0);
  vec2 n = vec2(-u.y, u.x);
  float pad = uHalfWidth + 1.0;
  vec2 p = mix(pa, pb, t) + u * (t * 2.0 - 1.0) * pad + n * s * pad;
  vLocal = vec2(t * len + (t * 2.0 - 1.0) * pad, s * pad);
  vLen = len;
  // w = 1: the quad is built in screen space, so vLocal must interpolate linearly there (NDC depth does too).
  vec4 c = t < 0.5 ? ca : cb;
  gl_Position = vec4(p / (0.5 * uViewport), c.z / c.w - uDepthBias, 1.0);
}
`;

export const RIM_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vLocal;
flat in float vLen;
flat in vec2 vS;
uniform float uHalfWidth;
uniform vec3 uColor;
uniform int uDebug; // 1: coverage to red only
uniform float uReveal; // the rim is drawn where its arc-length parameter is below this (1: all of it)
out vec4 outColor;
void main() {
  float along = max(max(-vLocal.x, vLocal.x - vLen), 0.0);
  float d = length(vec2(along, vLocal.y));
  float cov = 1.0 - smoothstep(uHalfWidth - 0.5, uHalfWidth + 0.5, d);
  vec3 col = uColor;
  if (uReveal < 1.0) {
    float s = mix(vS.x, vS.y, clamp(vLocal.x / max(vLen, 1e-6), 0.0, 1.0));
    cov *= 1.0 - smoothstep(uReveal - 0.004, uReveal, s);
    col *= 1.0 + 3.0 * exp(-(uReveal - s) / 0.03); // a bright head where the light is drawing
  }
  if (cov <= 0.0) discard;
  outColor = uDebug == 1 ? vec4(cov, 0.0, 0.0, cov) : vec4(col * cov, cov); // premultiplied
}
`;

// One point per probed vertex, at pixel i of a cols-wide float target; writes (displacement, field).
export const PROBE_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
${MODAL_SUMS}
in int aVertex;
uniform int uCols;
uniform vec2 uSize;
flat out vec2 vSums;
void main() {
  vSums = modalSums(aVertex);
  vec2 px = vec2(float(gl_VertexID % uCols) + 0.5, float(gl_VertexID / uCols) + 0.5);
  gl_Position = vec4(px / uSize * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 1.0;
}
`;

export const PROBE_FS = /* glsl */ `#version 300 es
precision highp float;
flat in vec2 vSums;
out vec4 outColor;
void main() {
  outColor = vec4(vSums, 0.0, 1.0);
}
`;

// A decorative glow ring on the plane z = 0 (strike feedback), drawn additively on top: a quad of half-size uRadius
// world units around uCenter; the ring's width is in pixels.
export const RING_VS = /* glsl */ `#version 300 es
precision highp float;
uniform mat4 uViewProj;
uniform vec2 uCenter;
uniform float uRadius;
out vec2 vP;
void main() {
  vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;
  vP = c * uRadius * 1.25;
  gl_Position = uViewProj * vec4(uCenter + vP, 0.0, 1.0);
}
`;

export const RING_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vP;
uniform float uRadius;
uniform float uWidth; // px
uniform vec3 uColor; // premultiplied radiance
uniform int uOutput;
out vec4 outColor;
${TONEMAP}
void main() {
  float r = length(vP);
  float px = max(fwidth(r), 1e-6);
  float d = abs(r - uRadius) / px;
  float a = exp(-d * d / (uWidth * uWidth)) + 0.25 * exp(-d / (6.0 * uWidth)) * step(r, uRadius);
  vec3 c = uColor * a;
  if (uOutput == 1) c = srgbEncode(acesFilmic(c));
  outColor = vec4(c, 0.0);
}
`;
