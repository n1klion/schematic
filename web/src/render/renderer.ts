// WebGL2 renderer: instanced rounded rects and SDF glyphs. Table positions and flags live in a float texture
// (one texel per slot), so moving or selecting a table is a single texel upload.

import { SDF_SIZE, type GlyphAtlas } from "./glyphs";
import { ACCENT_H, EMBED_DASH, FAR_ZOOM, HEADER, SHADOW_DY, GLYPH_WORDS, type Instances, LABEL_WORDS, LINE_WORDS, RECT_WORDS, ROW, SHADOW_SIGMA, type Scene } from "./scene";
import {
  FACING_K,
  FACING_MAX,
  FACING_MIN,
  MANY_LEN,
  MANY_SPREAD,
  ONE_SPREAD,
  ONE_X,
  SAME_SIDE_MIN,
  SAME_SIDE_PAD,
  SELF_REACH,
  SELF_REACH_K,
  SIDE_GAP,
  STUB,
} from "./lineGeometry";
import { type Theme, rgbaFloat } from "./theme";

export interface Camera {
  /** World point at the top-left corner of the canvas. */
  x: number;
  y: number;
  zoom: number;
}

const TABLE_TEX_WIDTH = 1024;
/** Text smaller than this many CSS pixels on screen is not drawn. */
const MIN_TEXT_PX = 3.5;
/** Segments per line curve. */
const LINE_SEGMENTS = 40;
/** Opacity of cards and lines that are not part of the focused selection (MongoGram: 0.35 / 0.18). */
const DIM_CARD = 0.35;
const DIM_LINE = 0.18;
/** Below this zoom card shadows are not drawn. */
const SHADOW_MIN_ZOOM = 0.2;
/** Below this zoom lines lose their cardinality markers and shrink to 1 CSS px. */
const LINE_FAR_ZOOM = 0.15;
/** Strip: stub, curve, stub (N + 3 vertex pairs), one bridging vertex, then 2 ends x 2 marker quads x 6 vertices. */
const LINE_VERTICES = 2 * (LINE_SEGMENTS + 3) + 1 + 2 * 2 * 6;

const COMMON = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform vec4 u_view;      // camera x, camera y, zoom, device pixel ratio
uniform vec2 u_size;      // canvas size in CSS pixels
uniform highp sampler2D u_tables;
uniform float u_focus;    // 1: a selection is focused, tables that are neither selected nor related are dimmed
const uint NO_SLOT = 0xffffffffu;
// Table texel z: 0 plain, 1 selected, 2 related to the selection.
float dimOf(uint slot, vec4 t) {
  return (u_focus > 0.5 && slot != NO_SLOT && t.z < 0.5) ? ${DIM_CARD.toFixed(2)} : 1.0;
}
vec4 tableData(uint slot) {
  if (slot == NO_SLOT) return vec4(0.0);
  return texelFetch(u_tables, ivec2(int(slot % ${TABLE_TEX_WIDTH}u), int(slot / ${TABLE_TEX_WIDTH}u)), 0);
}
vec4 clip(vec2 world) {
  vec2 p = (world - u_view.xy) * u_view.z / u_size * 2.0 - 1.0;
  return vec4(p.x, -p.y, 0.0, 1.0);
}
`;

const LINE_VS = /* glsl */ `${COMMON}
const int N = ${LINE_SEGMENTS};
const int CURVE_VERTS = 2 * (N + 3);
const float GAP = ${SIDE_GAP.toFixed(1)};        // horizontal gap that makes two tables "side by side", world units (see lineGeometry.ts)
const float FADE_ZOOM = ${FAR_ZOOM.toFixed(3)};   // lines fade out below this
const float FAR_ZOOM = ${LINE_FAR_ZOOM.toFixed(3)};   // below this: no markers, thin lines
in uint a_slotA;
in float a_rowA;
in uint a_slotB;
in float a_rowB;
in vec4 a_color;
in uint a_flags;
uniform vec4 u_selection;
uniform float u_force;   // 1: draw every instance highlighted
uniform int u_pass;      // 0: all lines, 1: only lines of unrelated tables, 2: only lines of the selection
out float v_across;   // signed CSS px distance from the line center
out float v_arc;      // CSS px along the line
flat out float v_half;
flat out float v_dashed;
out vec4 v_color;

vec2 bezier(float t, vec2 p0, vec2 p1, vec2 p2, vec2 p3) {
  float m = 1.0 - t;
  return m * m * m * p0 + 3.0 * m * m * t * p1 + 3.0 * m * t * t * p2 + t * t * t * p3;
}
vec2 bezierTangent(float t, vec2 p0, vec2 p1, vec2 p2, vec2 p3) {
  float m = 1.0 - t;
  return 3.0 * m * m * (p1 - p0) + 6.0 * m * t * (p2 - p1) + 3.0 * t * t * (p3 - p2);
}

void main() {
  vec4 ta = tableData(a_slotA);
  vec4 tb = tableData(a_slotB);
  float zoom = u_view.z;
  float px = 1.0 / zoom;   // one CSS pixel in world units
  bool hi = u_force > 0.5 || (ta.z > 0.5 && ta.z < 1.5) || (tb.z > 0.5 && tb.z < 1.5);
  if ((u_pass == 1 && hi) || (u_pass == 2 && !hi)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  bool isFar = zoom < FAR_ZOOM;
  float hw = u_force > 0.5 ? 1.65 : (hi ? 1.05 : (isFar ? 0.5 : 0.75));   // half width, CSS px (1.5 / 1.4x / 2.2x of MongoGram)
  float margin = hw + 1.0;       // room for antialiasing

  // Exit sides: +1 leaves through the right edge, -1 through the left (see lineShape in lineGeometry.ts).
  bool same = a_slotA == a_slotB;
  float sA = 1.0;
  float sB = 1.0;
  if (!same) {
    if (tb.x > ta.x + ta.w + GAP) { sB = -1.0; }
    else if (tb.x + tb.w + GAP < ta.x) { sA = -1.0; }
    else if (ta.x + 0.5 * ta.w <= tb.x + 0.5 * tb.w) { sA = -1.0; sB = -1.0; }
  }
  // Stub, marker and their sizes stay at least half their size on screen (K = lineScale(zoom)).
  float K = max(1.0, 0.5 / zoom);
  float stub = ${STUB.toFixed(1)} * K;
  vec2 e0 = vec2(sA > 0.0 ? ta.x + ta.w : ta.x, ta.y + a_rowA);   // line meets the card edge
  vec2 e3 = vec2(sB > 0.0 ? tb.x + tb.w : tb.x, tb.y + a_rowB);
  vec2 p0 = e0 + vec2(sA * stub, 0.0);                              // the curve runs between the stub ends
  vec2 p3 = e3 + vec2(sB * stub, 0.0);
  vec2 p1;
  vec2 p2;
  if (same) {
    float reach = ${SELF_REACH.toFixed(1)} + ${SELF_REACH_K.toFixed(2)} * abs(e3.y - e0.y);
    p1 = vec2(e0.x + reach, e0.y);
    p2 = vec2(e3.x + reach, e3.y);
  } else {
    float dx = abs(p3.x - p0.x);
    float reach = sA == sB ? max(${SAME_SIDE_MIN.toFixed(1)}, dx + ${SAME_SIDE_PAD.toFixed(1)}) : max(${FACING_MIN.toFixed(1)}, min(dx * ${FACING_K.toFixed(2)}, ${FACING_MAX.toFixed(1)}));
    p1 = p0 + vec2(sA * reach, 0.0);
    p2 = p3 + vec2(sB * reach, 0.0);
  }
  float len = 0.5 * (length(p1 - p0) + length(p2 - p1) + length(p3 - p2) + length(p3 - p0)) * zoom;
  float stubPx = stub * zoom;

  int id = gl_VertexID;
  vec2 pos;
  float across = 0.0;
  float arc = 0.0;
  float dashed = 0.0;
  if (id <= CURVE_VERTS) {
    // Vertex pair 0 sits on the card edge, 1..N+1 sample the curve, N+2 sits on the other card edge.
    int i = min(id, CURVE_VERTS - 1);
    int k = i / 2;
    float t = clamp(float(k - 1) / float(N), 0.0, 1.0);
    float side = (i % 2 == 0) ? -1.0 : 1.0;
    vec2 d = bezierTangent(t, p0, p1, p2, p3);
    vec2 n = normalize(vec2(-d.y, d.x) + vec2(1e-6, 0.0));
    vec2 c = bezier(t, p0, p1, p2, p3);
    arc = stubPx + t * len;
    if (k == 0) { c = e0; arc = 0.0; }
    if (k == N + 2) { c = e3; arc = stubPx + len + stubPx; }
    pos = c + n * side * margin * px;
    across = side * margin;
    dashed = float((a_flags & 1u) != 0u);
  } else {
    int m = id - CURVE_VERTS - 1;
    int e = m / 12;
    int q = (m % 12) / 6;
    int j = m % 6;
    int c = min(max(j - 1, 0), 3);
    vec2 end = e == 0 ? e0 : e3;
    float s = e == 0 ? sA : sB;
    uint many = e == 0 ? 2u : 8u;
    uint one = e == 0 ? 4u : 16u;
    vec2 a = end;
    vec2 b = end;
    if (isFar) {
      // Markers are degenerate: a == b == end.
    } else if ((a_flags & many) != 0u) {
      // Crow's foot: two strokes from the apex on the line to either side of the line on the card edge (the stub is the third).
      a = end + vec2(0.0, (q == 0 ? -${MANY_SPREAD.toFixed(1)} : ${MANY_SPREAD.toFixed(1)}) * K);
      b = end + vec2(s * ${MANY_LEN.toFixed(1)} * K, 0.0);
    } else if (q == 0 && (a_flags & one) != 0u) {
      a = end + vec2(s * ${ONE_X.toFixed(1)} * K, -${ONE_SPREAD.toFixed(1)} * K);
      b = end + vec2(s * ${ONE_X.toFixed(1)} * K, ${ONE_SPREAD.toFixed(1)} * K);
    }
    vec2 d = b - a;
    vec2 n = length(d) > 0.0 ? normalize(vec2(-d.y, d.x)) : vec2(0.0);
    float side = (c % 2 == 0) ? -1.0 : 1.0;
    pos = (c < 2 ? a : b) + n * side * margin * px;
    across = side * margin;
  }
  gl_Position = clip(pos);
  v_across = across;
  v_arc = arc;
  v_half = hw;
  v_dashed = dashed;
  vec4 col = hi ? u_selection : a_color;
  float fade = hi ? 1.0 : mix(0.25, 1.0, smoothstep(0.05, FADE_ZOOM, zoom));
  col.a *= fade * ((u_focus > 0.5 && !hi) ? ${DIM_LINE.toFixed(2)} : 1.0);
  v_color = vec4(col.rgb * col.a, col.a);
}`;

const LINE_FS = /* glsl */ `#version 300 es
precision highp float;
uniform vec4 u_view;
in float v_across;
in float v_arc;
flat in float v_half;
flat in float v_dashed;
in vec4 v_color;
out vec4 color;
void main() {
  float px = 1.0 / u_view.w;
  float a = clamp((v_half - abs(v_across)) / px + 0.5, 0.0, 1.0);
  if (v_dashed > 0.5) {
    float m = mod(v_arc, 10.0);   // dash 6, gap 4 (CSS px)
    float dd = m < 6.0 ? min(m, 6.0 - m) : -min(m - 6.0, 10.0 - m);
    a *= clamp(dd / px + 0.5, 0.0, 1.0);
  }
  if (a <= 0.0) discard;
  color = v_color * a;
}`;

const RECT_VS = /* glsl */ `${COMMON}
in vec2 a_corner;
in vec4 a_rect;
in vec4 a_fill;
in vec4 a_stroke;
in float a_radius;
in uint a_slot;
in vec4 a_tint;
in uint a_flags;     // 1 shadow, 2 dashed stroke, 4 row hairlines, 16 card, 32 card accent strip
uniform float u_farZoom;
uniform vec4 u_selection;
uniform vec4 u_border;
out vec2 v_p;
out vec2 v_half;
out float v_radius;
out vec4 v_fill;
out vec4 v_stroke;
out float v_sigma;      // shadow: blur sigma in CSS px
out vec4 v_accent;      // card: accent strip color
out vec4 v_line;        // card: hairline under the header
out vec4 v_sel;         // selection ring color
flat out uint v_flags;
void main() {
  vec4 t = tableData(a_slot);
  float zoom = u_view.z;
  bool shadow = (a_flags & 1u) != 0u;
  if (shadow && zoom < ${SHADOW_MIN_ZOOM.toFixed(2)}) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  bool card = (a_flags & 16u) != 0u;
  bool selected = t.z > 0.5 && t.z < 1.5 && a_stroke.a > 0.0 && !card && !shadow;
  float pad = shadow ? ${(3 * SHADOW_SIGMA).toFixed(1)} : (selected ? 16.0 : 3.0) / zoom;   // room for the stroke, antialiasing or blur, world units
  vec2 size = a_rect.zw;
  vec2 local = -pad + a_corner * (size + 2.0 * pad);
  gl_Position = clip(a_rect.xy + t.xy + local);
  v_p = (local - size * 0.5) * zoom;   // CSS pixels from the rect center
  v_half = size * 0.5 * zoom;
  v_radius = min(a_radius * zoom, min(v_half.x, v_half.y));
  float dim = dimOf(a_slot, t);
  vec3 fillRgb = zoom < u_farZoom ? mix(a_fill.rgb, a_tint.rgb, a_tint.a) : a_fill.rgb;
  v_fill = vec4(fillRgb * a_fill.a, a_fill.a) * dim;
  v_stroke = vec4(a_stroke.rgb * a_stroke.a, a_stroke.a) * dim;
  v_accent = vec4(a_tint.rgb, 1.0) * dim;
  v_line = vec4(u_border.rgb * u_border.a, u_border.a) * dim;
  v_sel = vec4(u_selection.rgb * u_selection.a, u_selection.a) * dim;
  v_sigma = ${SHADOW_SIGMA.toFixed(1)} * zoom;
  v_flags = a_flags | (selected ? 8u : 0u);
}`;

const RECT_FS = /* glsl */ `#version 300 es
precision highp float;
uniform vec4 u_view;
uniform float u_farZoom;
in vec2 v_p;
in vec2 v_half;
in float v_radius;
in vec4 v_fill;
in vec4 v_stroke;
in float v_sigma;
in vec4 v_accent;
in vec4 v_line;
in vec4 v_sel;
flat in uint v_flags;
out vec4 color;
float roundedBox(vec2 p, vec2 hs, float r) {
  vec2 q = abs(p) - hs + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;   // CSS pixels, < 0 inside
}
void main() {
  float zoom = u_view.z;
  float px = 1.0 / u_view.w;
  float d = roundedBox(v_p, v_half, v_radius);
  if ((v_flags & 1u) != 0u) {
    // Soft shadow: a blurred edge (gaussian blur of a straight edge), hidden under the card itself.
    float a = 1.0 - smoothstep(-2.0 * v_sigma, 2.0 * v_sigma, d);
    float dCard = roundedBox(v_p + vec2(0.0, ${SHADOW_DY.toFixed(1)} * zoom), v_half, v_radius);
    a *= clamp(dCard / px + 1.5, 0.0, 1.0);
    color = v_fill * a;
    if (color.a <= 0.0) discard;
    return;
  }
  float outer = clamp(0.5 - d / px, 0.0, 1.0);
  if ((v_flags & 16u) != 0u) {
    // Card: body, header, accent strip and the hairline under the header, all inside one SDF (no seams).
    vec4 c = v_fill;
    if (zoom >= u_farZoom) {
      float yy = v_p.y + v_half.y;   // CSS pixels from the card's top
      c = mix(c, v_stroke, clamp(0.5 + (${HEADER.toFixed(1)} * zoom - yy) / px, 0.0, 1.0));
      float lc = ${HEADER.toFixed(1)} * zoom - 0.5 * px;
      c = mix(c, v_line, clamp(0.5 + (0.5 * px - abs(yy - lc)) / px, 0.0, 1.0) * v_line.a);
      if ((v_flags & 32u) != 0u) c = mix(c, v_accent, clamp(0.5 + (${ACCENT_H.toFixed(1)} * zoom - yy) / px, 0.0, 1.0));
    }
    color = c * outer;
    if (color.a <= 0.0) discard;
    return;
  }
  float inner = v_stroke.a > 0.0 ? clamp(0.5 - (d + px) / px, 0.0, 1.0) : outer;
  float ring = outer - inner;
  float selA = 0.0;
  if ((v_flags & 8u) != 0u) {
    // Selection: a 2 px ring 1 px outside the border, and a faint glow around it.
    float r1 = clamp(0.5 - (d - 3.0) / px, 0.0, 1.0) - clamp(0.5 - (d - 1.0) / px, 0.0, 1.0);
    float glow = 0.22 * exp(-max(d - 3.0, 0.0) / 4.0) * (1.0 - clamp(0.5 - (d - 3.0) / px, 0.0, 1.0)) * clamp(0.5 + d / px, 0.0, 1.0);
    selA = r1 + glow;
  }
  if ((v_flags & 2u) != 0u) {
    // Dashed border: the dash pattern runs along the edge nearest to the pixel (world units).
    vec2 q = abs(v_p) - v_half;
    float along = (q.x > q.y ? v_p.y : v_p.x) / zoom;
    float period = ${(EMBED_DASH[0] + EMBED_DASH[1]).toFixed(1)};
    if (period * zoom < 2.5) {
      ring *= ${(EMBED_DASH[0] / (EMBED_DASH[0] + EMBED_DASH[1])).toFixed(3)};
    } else {
      float m = mod(along + 1000.0 * period, period);
      float dd = m < ${EMBED_DASH[0].toFixed(1)} ? min(m, ${EMBED_DASH[0].toFixed(1)} - m) : -min(m - ${EMBED_DASH[0].toFixed(1)}, period - m);
      ring *= clamp(dd * zoom / px + 0.5, 0.0, 1.0);
    }
  }
  float fillA = inner;
  if ((v_flags & 4u) != 0u) {
    // Hairlines between rows: one world unit thick at the top of every row but the first.
    float ly = (v_p.y + v_half.y) / zoom;
    float dd = abs(mod(ly - 0.5 + ${(ROW / 2).toFixed(1)}, ${ROW.toFixed(1)}) - ${(ROW / 2).toFixed(1)});
    float line = clamp((0.5 - dd) * zoom / px + 0.5, 0.0, 1.0);
    fillA *= ly < ${(ROW / 2).toFixed(1)} || zoom < u_farZoom ? 0.0 : line;
  }
  color = v_fill * fillA + v_stroke * ring + v_sel * selA;
  if (color.a <= 0.0) discard;
}`;

const GLYPH_VS = /* glsl */ `${COMMON}
in vec2 a_corner;
in vec3 a_pos;      // x, y, scale
in uvec4 a_uv;      // atlas x, y, w, h in texels
in vec4 a_color;
in uint a_slot;
uniform vec2 u_atlasSize;
uniform float u_minPx;
out vec2 v_uv;
out vec4 v_color;
void main() {
  float screenPx = a_pos.z * ${SDF_SIZE}.0 * u_view.z;
  if (screenPx < u_minPx) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec4 t = tableData(a_slot);
  vec2 size = vec2(a_uv.zw) * a_pos.z;
  gl_Position = clip(a_pos.xy + t.xy + a_corner * size);
  v_uv = (vec2(a_uv.xy) + a_corner * vec2(a_uv.zw)) / u_atlasSize;
  v_color = vec4(a_color.rgb * a_color.a, a_color.a) * dimOf(a_slot, t);
}`;

const LABEL_VS = /* glsl */ `${COMMON}
in vec2 a_corner;
in vec4 a_pos;      // anchor x, y, offset dx, dy
in float a_scale;
in uvec4 a_uv;      // atlas x, y, w, h in texels
in vec4 a_color;
in uint a_slot;
in vec4 a_lim;      // minPx, maxK, zoomMin, zoomMax
uniform vec2 u_atlasSize;
out vec2 v_uv;
out vec4 v_color;
void main() {
  float zoom = u_view.z;
  if (zoom < a_lim.z || zoom >= a_lim.w) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float k = clamp(a_lim.x / (a_scale * ${SDF_SIZE}.0 * zoom), 1.0, max(1.0, a_lim.y));
  vec4 t = tableData(a_slot);
  vec2 size = vec2(a_uv.zw) * a_scale * k;
  gl_Position = clip(a_pos.xy + t.xy + a_pos.zw * k + a_corner * size);
  v_uv = (vec2(a_uv.xy) + a_corner * vec2(a_uv.zw)) / u_atlasSize;
  v_color = vec4(a_color.rgb * a_color.a, a_color.a) * dimOf(a_slot, t);
}`;

const GLYPH_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_atlas;
in vec2 v_uv;
in vec4 v_color;
out vec4 color;
void main() {
  float d = texture(u_atlas, v_uv).r;
  float w = max(fwidth(d) * 0.75, 0.02);
  float a = smoothstep(0.75 - w, 0.75 + w, d);
  if (a <= 0.0) discard;
  color = v_color * a;
}`;

interface Program {
  program: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
  attribs: Record<string, number>;
}

interface Layer {
  buffer: WebGLBuffer;
  vao: WebGLVertexArrayObject;
  count: number;
  kind: "rect" | "glyph" | "label" | "line";
}

export class Renderer {
  readonly gl: WebGL2RenderingContext;
  private rectProgram: Program;
  private glyphProgram: Program;
  private labelProgram: Program;
  private lineProgram: Program;
  private corners: WebGLBuffer;
  private tableTex: WebGLTexture;
  private tableData = new Float32Array(0);
  private atlasTex: WebGLTexture;
  private atlasVersion = -1;
  private layers: Partial<Record<"groupRects" | "groupLabels" | "lines" | "shadows" | "rects" | "rowBands" | "glyphs" | "labels" | "badgeRects" | "badgeGlyphs" | "overlay", Layer>> = {};
  private scene: Scene | null = null;
  /** Index of a line instance drawn highlighted on top of the other lines (a selected relationship). */
  highlightLine: number | null = null;
  /** A selection is focused: tables with state 0 and their lines are dimmed (a uniform, no instance changes). */
  focus = false;
  /** Clear to transparent instead of the theme's background (needs a context created with `alpha`). */
  transparent = false;
  /** Slots drawn again on top of everything (the ones being dragged). */
  top: number[] = [];
  width = 1;
  height = 1;
  dpr = 1;

  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly atlas: GlyphAtlas,
    public theme: Theme,
    /** `alpha`: the drawing buffer has an alpha channel (needed to export a transparent background). */
    opts: { alpha?: boolean } = {},
  ) {
    const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true, alpha: opts.alpha ?? false });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.rectProgram = program(gl, RECT_VS, RECT_FS);
    this.glyphProgram = program(gl, GLYPH_VS, GLYPH_FS);
    this.labelProgram = program(gl, LABEL_VS, GLYPH_FS);
    this.lineProgram = program(gl, LINE_VS, LINE_FS);
    this.corners = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    this.tableTex = gl.createTexture()!;
    this.atlasTex = gl.createTexture()!;
    for (const tex of [this.tableTex, this.atlasTex]) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    gl.bindTexture(gl.TEXTURE_2D, this.tableTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  /** Frees the GPU context (a renderer made for a one-off export). */
  dispose() {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  resize(width: number, height: number, dpr: number) {
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
  }

  setScene(scene: Scene, positions: Float32Array) {
    this.scene = scene;
    this.top = [];
    this.layers.shadows = this.layer("rect", scene.shadows, this.layers.shadows);
    this.layers.rects = this.layer("rect", scene.rects, this.layers.rects);
    this.layers.glyphs = this.layer("glyph", scene.glyphs, this.layers.glyphs);
    this.layers.labels = this.layer("label", scene.labels, this.layers.labels);
    const n = scene.tables.length;
    const rows = Math.max(1, Math.ceil(n / TABLE_TEX_WIDTH));
    this.tableData = new Float32Array(TABLE_TEX_WIDTH * rows * 4);
    for (let s = 0; s < n; s++) {
      this.tableData[s * 4] = positions[s * 2]!;
      this.tableData[s * 4 + 1] = positions[s * 2 + 1]!;
      this.tableData[s * 4 + 3] = scene.sizes[s * 2]!;
    }
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tableTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TABLE_TEX_WIDTH, rows, 0, gl.RGBA, gl.FLOAT, this.tableData);
  }

  setGroups(g: { rects: Instances; labels: Instances }) {
    this.layers.groupRects = this.layer("rect", g.rects, this.layers.groupRects);
    this.layers.groupLabels = this.layer("label", g.labels, this.layers.groupLabels);
  }

  /** Rects drawn over everything in world coordinates (the marquee); `null` hides them. */
  setOverlay(rects: Instances | null) {
    if (rects) this.layers.overlay = this.layer("rect", rects, this.layers.overlay);
    else if (this.layers.overlay) this.layers.overlay.count = 0;
  }

  /** Bands over the endpoint rows of the selected relationship (slot-attached rects; `slots[i]` is the table of rect `i`). */
  setRowBands(b: { rects: Instances; slots: number[] } | null) {
    this.bandSlots = b ? b.slots : [];
    if (b) this.layers.rowBands = this.layer("rect", b.rects, this.layers.rowBands);
    else if (this.layers.rowBands) this.layers.rowBands.count = 0;
  }
  private bandSlots: number[] = [];

  /** Comment badges (slot-attached, drawn over the cards); `null` removes them. */
  setBadges(b: { rects: Instances; glyphs: Instances } | null) {
    if (b) {
      this.layers.badgeRects = this.layer("rect", b.rects, this.layers.badgeRects);
      this.layers.badgeGlyphs = this.layer("glyph", b.glyphs, this.layers.badgeGlyphs);
    } else {
      if (this.layers.badgeRects) this.layers.badgeRects.count = 0;
      if (this.layers.badgeGlyphs) this.layers.badgeGlyphs.count = 0;
    }
  }

  setLines(lines: Instances) {
    this.layers.lines = this.layer("line", lines, this.layers.lines);
  }

  /** Moves one table. */
  setPosition(slot: number, x: number, y: number) {
    this.tableData[slot * 4] = x;
    this.tableData[slot * 4 + 1] = y;
    this.uploadTexel(slot);
  }

  /** Moves several tables (`xy`: `[x, y]` per slot) with one texture upload of the rows they span, for animations. */
  setPositions(slots: ArrayLike<number>, xy: ArrayLike<number>) {
    if (slots.length === 0) return;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i]!;
      this.tableData[slot * 4] = xy[i * 2]!;
      this.tableData[slot * 4 + 1] = xy[i * 2 + 1]!;
      lo = Math.min(lo, slot);
      hi = Math.max(hi, slot);
    }
    const gl = this.gl;
    const first = Math.floor(lo / TABLE_TEX_WIDTH);
    const last = Math.floor(hi / TABLE_TEX_WIDTH);
    gl.bindTexture(gl.TEXTURE_2D, this.tableTex);
    const rows = this.tableData.subarray(first * TABLE_TEX_WIDTH * 4, (last + 1) * TABLE_TEX_WIDTH * 4);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, first, TABLE_TEX_WIDTH, last - first + 1, gl.RGBA, gl.FLOAT, rows);
  }

  setSelected(slot: number, selected: boolean) {
    this.setState(slot, selected ? 1 : 0);
  }

  /** Focus state of a table: 0 plain, 1 selected (outlined, its lines highlighted), 2 related to the selection. */
  setState(slot: number, state: 0 | 1 | 2) {
    if (this.tableData[slot * 4 + 2] === state) return;
    this.tableData[slot * 4 + 2] = state;
    this.uploadTexel(slot);
  }

  /** The state of a table (see `setState`). */
  stateOf(slot: number): number {
    return this.tableData[slot * 4 + 2] ?? 0;
  }

  private uploadTexel(slot: number) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tableTex);
    const texel = this.tableData.subarray(slot * 4, slot * 4 + 4);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, slot % TABLE_TEX_WIDTH, Math.floor(slot / TABLE_TEX_WIDTH), 1, 1, gl.RGBA, gl.FLOAT, texel);
  }

  render(camera: Camera) {
    const gl = this.gl;
    if (this.atlas.version !== this.atlasVersion) {
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, this.atlas.size, this.atlas.size, 0, gl.RED, gl.UNSIGNED_BYTE, this.atlas.data);
      this.atlasVersion = this.atlas.version;
    }
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(...(this.transparent ? ([0, 0, 0, 0] as [number, number, number, number]) : rgbaFloat(this.theme.background)));
    gl.clear(gl.COLOR_BUFFER_BIT);

    const view = [camera.x, camera.y, camera.zoom, this.dpr] as const;
    const { groupRects, groupLabels, lines, shadows, rects, rowBands, glyphs, labels } = this.layers;
    // Far level of detail: row text is replaced by the table labels (the other one is not even submitted).
    const far = camera.zoom < FAR_ZOOM;
    for (const layer of [groupRects, groupLabels, lines, shadows, rects, rowBands, far ? labels : glyphs]) {
      if (layer && layer.count > 0) {
        // With a focused selection the lines of the selection are drawn over the dimmed ones.
        if (layer === lines && this.focus) {
          this.draw(layer, view, 0, layer.count, false, 1);
          this.draw(layer, view, 0, layer.count, false, 2);
        } else this.draw(layer, view, 0, layer.count);
      }
      if (layer && layer === lines && this.highlightLine !== null && this.highlightLine < layer.count) {
        this.draw(layer, view, this.highlightLine, 1, true);
      }
    }
    // Badges sit outside the cards; the dragged (top) cards are drawn over them below.
    const { badgeRects, badgeGlyphs } = this.layers;
    for (const layer of [badgeRects, badgeGlyphs]) if (layer && layer.count > 0) this.draw(layer, view, 0, layer.count);
    if (this.scene && rects && glyphs && labels) {
      const text = far ? labels : glyphs;
      const starts = far ? this.scene.labelStart : this.scene.glyphStart;
      // Runs of consecutive slots are drawn with one call each (selecting everything is a single run).
      const top = this.top;
      for (let i = 0; i < top.length; ) {
        let j = i + 1;
        while (j < top.length && top[j] === top[j - 1]! + 1) j++;
        const first = top[i]!;
        const end = top[j - 1]! + 1;
        const r0 = this.scene.rectStart[first]!;
        const g0 = starts[first]!;
        this.draw(rects, view, r0, this.scene.rectStart[end]! - r0);
        // Row bands of the cards just redrawn on top.
        if (rowBands) for (let k = 0; k < this.bandSlots.length; k++) if (this.bandSlots[k]! >= first && this.bandSlots[k]! < end) this.draw(rowBands, view, k, 1);
        this.draw(text, view, g0, starts[end]! - g0);
        i = j;
      }
    }
    const overlay = this.layers.overlay;
    if (overlay && overlay.count > 0) this.draw(overlay, view, 0, overlay.count);
  }

  /** Draws instances `[first, first + count)` of a layer. WebGL2 has no base instance, so the attributes are
   * re-pointed at the first instance. */
  private draw(layer: Layer, view: readonly [number, number, number, number], first: number, count: number, force = false, pass = 0) {
    if (count <= 0) return;
    const gl = this.gl;
    const p = this.programOf(layer.kind);
    gl.useProgram(p.program);
    gl.uniform4f(p.uniforms.u_view!, ...view);
    gl.uniform2f(p.uniforms.u_size!, this.width, this.height);
    gl.uniform1f(p.uniforms.u_focus!, this.focus ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tableTex);
    gl.uniform1i(p.uniforms.u_tables!, 0);
    if (layer.kind === "rect") {
      gl.uniform1f(p.uniforms.u_farZoom!, FAR_ZOOM);
      gl.uniform4f(p.uniforms.u_selection!, ...rgbaFloat(this.theme.selection));
      gl.uniform4f(p.uniforms.u_border!, ...rgbaFloat(this.theme.border));
    }
    if (layer.kind === "glyph" || layer.kind === "label") {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.atlasTex);
      gl.uniform1i(p.uniforms.u_atlas!, 1);
      gl.uniform2f(p.uniforms.u_atlasSize!, this.atlas.size, this.atlas.size);
      if (layer.kind === "glyph") gl.uniform1f(p.uniforms.u_minPx!, MIN_TEXT_PX);
    }
    gl.bindVertexArray(layer.vao);
    if (first > 0) this.pointAttributes(layer, first);
    if (layer.kind === "line") {
      gl.uniform4f(p.uniforms.u_selection!, ...rgbaFloat(this.theme.selection));
      gl.uniform1f(p.uniforms.u_force!, force ? 1 : 0);
      gl.uniform1i(p.uniforms.u_pass!, pass);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, LINE_VERTICES, count);
    } else {
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    }
    if (first > 0) this.pointAttributes(layer, 0);
    gl.bindVertexArray(null);
  }

  private programOf(kind: Layer["kind"]): Program {
    return kind === "rect" ? this.rectProgram : kind === "glyph" ? this.glyphProgram : kind === "label" ? this.labelProgram : this.lineProgram;
  }

  private layer(kind: Layer["kind"], inst: Instances, old?: Layer): Layer {
    const gl = this.gl;
    const layer = old ?? { buffer: gl.createBuffer()!, vao: gl.createVertexArray()!, count: 0, kind };
    gl.bindBuffer(gl.ARRAY_BUFFER, layer.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, inst.bytes, gl.STATIC_DRAW);
    layer.count = inst.count;
    gl.bindVertexArray(layer.vao);
    if (kind !== "line") {
      const p = this.programOf(kind);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
      gl.enableVertexAttribArray(p.attribs.a_corner!);
      gl.vertexAttribPointer(p.attribs.a_corner!, 2, gl.FLOAT, false, 0, 0);
    }
    this.pointAttributes(layer, 0);
    gl.bindVertexArray(null);
    return layer;
  }

  /** Points the per-instance attributes of the bound VAO at instance `first`. */
  private pointAttributes(layer: Layer, first: number) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, layer.buffer);
    if (layer.kind === "rect") {
      const a = this.rectProgram.attribs;
      const stride = RECT_WORDS * 4;
      const o = first * stride;
      attrib(gl, a.a_rect!, 4, gl.FLOAT, false, stride, o);
      attrib(gl, a.a_fill!, 4, gl.UNSIGNED_BYTE, true, stride, o + 16);
      attrib(gl, a.a_stroke!, 4, gl.UNSIGNED_BYTE, true, stride, o + 20);
      attrib(gl, a.a_radius!, 1, gl.FLOAT, false, stride, o + 24);
      attribInt(gl, a.a_slot!, 1, gl.UNSIGNED_INT, stride, o + 28);
      attrib(gl, a.a_tint!, 4, gl.UNSIGNED_BYTE, true, stride, o + 32);
      attribInt(gl, a.a_flags!, 1, gl.UNSIGNED_INT, stride, o + 36);
    } else if (layer.kind === "line") {
      const a = this.lineProgram.attribs;
      const stride = LINE_WORDS * 4;
      const o = first * stride;
      attribInt(gl, a.a_slotA!, 1, gl.UNSIGNED_INT, stride, o);
      attrib(gl, a.a_rowA!, 1, gl.FLOAT, false, stride, o + 4);
      attribInt(gl, a.a_slotB!, 1, gl.UNSIGNED_INT, stride, o + 8);
      attrib(gl, a.a_rowB!, 1, gl.FLOAT, false, stride, o + 12);
      attrib(gl, a.a_color!, 4, gl.UNSIGNED_BYTE, true, stride, o + 16);
      attribInt(gl, a.a_flags!, 1, gl.UNSIGNED_INT, stride, o + 20);
    } else if (layer.kind === "label") {
      const a = this.labelProgram.attribs;
      const stride = LABEL_WORDS * 4;
      const o = first * stride;
      attrib(gl, a.a_pos!, 4, gl.FLOAT, false, stride, o);
      attrib(gl, a.a_scale!, 1, gl.FLOAT, false, stride, o + 16);
      attribInt(gl, a.a_uv!, 4, gl.UNSIGNED_SHORT, stride, o + 20);
      attrib(gl, a.a_color!, 4, gl.UNSIGNED_BYTE, true, stride, o + 28);
      attribInt(gl, a.a_slot!, 1, gl.UNSIGNED_INT, stride, o + 32);
      attrib(gl, a.a_lim!, 4, gl.FLOAT, false, stride, o + 36);
    } else {
      const a = this.glyphProgram.attribs;
      const stride = GLYPH_WORDS * 4;
      const o = first * stride;
      attrib(gl, a.a_pos!, 3, gl.FLOAT, false, stride, o);
      attribInt(gl, a.a_uv!, 4, gl.UNSIGNED_SHORT, stride, o + 12);
      attrib(gl, a.a_color!, 4, gl.UNSIGNED_BYTE, true, stride, o + 20);
      attribInt(gl, a.a_slot!, 1, gl.UNSIGNED_INT, stride, o + 24);
    }
  }
}

function attrib(gl: WebGL2RenderingContext, loc: number, size: number, type: number, norm: boolean, stride: number, offset: number) {
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, size, type, norm, stride, offset);
  gl.vertexAttribDivisor(loc, 1);
}

function attribInt(gl: WebGL2RenderingContext, loc: number, size: number, type: number, stride: number, offset: number) {
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribIPointer(loc, size, type, stride, offset);
  gl.vertexAttribDivisor(loc, 1);
}

/** Shader sources, exported so tests can lint them without a GL context. */
export const SHADER_SOURCES = { LINE_VS, LINE_FS, RECT_VS, RECT_FS, GLYPH_VS, LABEL_VS, GLYPH_FS };

function program(gl: WebGL2RenderingContext, vs: string, fs: string): Program {
  const p = gl.createProgram()!;
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`shader: ${gl.getShaderInfoLog(s)}`);
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`program: ${gl.getProgramInfoLog(p)}`);
  const uniforms: Program["uniforms"] = {};
  for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number; i < n; i++) {
    const name = gl.getActiveUniform(p, i)!.name;
    uniforms[name] = gl.getUniformLocation(p, name);
  }
  const attribs: Program["attribs"] = {};
  for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES) as number; i < n; i++) {
    const name = gl.getActiveAttrib(p, i)!.name;
    attribs[name] = gl.getAttribLocation(p, name);
  }
  return { program: p, uniforms, attribs };
}
