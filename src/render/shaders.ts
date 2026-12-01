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

// Drawn without indices: corner k of triangle e is vertex 3e + k, and every corner carries the triangle's three
// mesh vertex ids, so the fragment shader gets all three field values (flat) plus barycentrics.
export const DRUM_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
${MODAL_SUMS}
uniform mat4 uViewProj;
uniform float uHeight;
uniform float uZeroEps; // |field| below this is treated as exactly zero (numerical zeros of the eigenvectors)
layout(location = 0) in vec2 aPos;
layout(location = 1) in ivec3 aTri;
layout(location = 2) in int aBnd; // bit k set: vertex k of this triangle lies on the boundary
out vec3 vWorld;
out vec3 vBary;
out float vDisp;
flat out vec3 vVals;
flat out int vBnd;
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
  vWorld = vec3(aPos, uHeight * vDisp);
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}
`;

export const DRUM_FS = /* glsl */ `#version 300 es
precision highp float;
in vec3 vWorld;
in vec3 vBary;
in float vDisp;
flat in vec3 vVals;
flat in int vBnd;
uniform float uLineHalfWidth; // px
uniform float uLineGain;
uniform float uTint; // displacement -> colour scale
uniform int uDebug; // 1: write nodal-line coverage to red only
out vec4 outColor;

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
  vec3 px = dFdx(vWorld);
  vec3 py = dFdy(vWorld);
  float d = zeroSetDistance(bx, by);
  float core = 1.0 - smoothstep(uLineHalfWidth - 0.5, uLineHalfWidth + 0.5, d);
  if (uDebug == 1) {
    outColor = vec4(core, 0.0, 0.0, 1.0);
    return;
  }
  vec3 n = normalize(cross(px, py));
  if (n.z < 0.0) n = -n;
  vec3 light = normalize(vec3(-0.4, -0.6, 0.7));
  float diff = max(dot(n, light), 0.0);
  float rim = pow(1.0 - n.z, 2.0);
  float t = clamp(vDisp * uTint, -1.0, 1.0);
  vec3 base = vec3(0.055, 0.075, 0.115);
  base = mix(base, vec3(0.32, 0.16, 0.06), max(t, 0.0));
  base = mix(base, vec3(0.05, 0.20, 0.32), max(-t, 0.0));
  vec3 col = base * (0.35 + 0.9 * diff) + 0.25 * rim * vec3(0.3, 0.5, 0.9);
  float halo = exp(-d / 5.0);
  vec3 lineCol = vec3(0.55, 0.95, 1.0);
  col += uLineGain * (core * lineCol * 1.1 + 0.45 * halo * lineCol * vec3(0.4, 0.8, 1.0));
  outColor = vec4(col, 1.0);
}
`;

// The rim: boundary edges drawn as screen-space quads of constant pixel width, one instance per edge. Corner c of the
// strip is (end t, side s); the quad is the segment widened by halfWidth + 1 px on each side and at each end, and the
// fragment measures its distance to the segment in pixels. Boundary values are zero, so the rim lies at z = 0.
export const RIM_VS = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec2 aA;
layout(location = 1) in vec2 aB;
uniform mat4 uViewProj;
uniform vec2 uViewport; // px
uniform float uHalfWidth; // px
uniform float uDepthBias; // NDC, pulls the rim in front of the membrane edge it sits on
out vec2 vLocal; // (along, across) in px from the segment start
flat out float vLen;
void main() {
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
uniform float uHalfWidth;
uniform vec3 uColor;
uniform int uDebug; // 1: coverage to red only
out vec4 outColor;
void main() {
  float along = max(max(-vLocal.x, vLocal.x - vLen), 0.0);
  float d = length(vec2(along, vLocal.y));
  float cov = 1.0 - smoothstep(uHalfWidth - 0.5, uHalfWidth + 0.5, d);
  if (cov <= 0.0) discard;
  outColor = uDebug == 1 ? vec4(cov, 0.0, 0.0, cov) : vec4(uColor * cov, cov); // premultiplied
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
