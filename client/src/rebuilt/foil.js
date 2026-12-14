// The card lab's foil finishes (src/cardShader.js), as a chunk every layer of the rebuilt card shares: the frame, the
// art and (via the frame's text boxes) the words' ground all call foilAll with their own exact masks, so a finish can
// go on the whole card, the frame, its body alone, the art, the name and type plates, or the art's bright areas, and
// it lies over the card as one surface. The frame passes its real relief as the normal, so the foil catches the
// plates' bevels; the art can be embossed from its own brightness.
//
// Finishes: 1 rainbow, 2 etched, 3 surge, 4 fracture (the card stays plain; its glass shards are their own layer,
// shards.js), 5 galaxy, 6 gilded, 7 cracked glass; 8 polished gold (the frame only, off its relief) is the builder's.
// The supporter-style finishes (9 ghost, 10 molten gold, 11 aurora, 12 diamond) grade the whole picture rather than
// lighting a metal layer, and carry their own glare and coloured rim (applyFinish). Any finish can be kept off the
// art's subject ("Behind the subject": the art and pop layers set f_subject from the depth before calling foilAll).
// Blend: lit from beneath (the foil a metal layer under the inks, as Arena lights its premium cards) or laid over.

import * as THREE from 'three';

export const FOIL_UNIFORMS = () => ({
  uFoil: { value: 0 }, uMask: { value: 0 }, uFoilStrength: { value: 0.85 },
  uFoil2: { value: 0 }, uMask2: { value: 0 }, uFoil2Strength: { value: 0.7 },
  uComposite: { value: 0 }, uEmboss: { value: 0 }, uCardMM: { value: new THREE.Vector2(63, 88) },
  uBehind: { value: 0 }, uGlare: { value: 0.6 },
});

/** copies the builder's foil settings into a material's uniforms */
export function setFoil(mat, s, cardMM) {
  const u = mat.uniforms;
  u.uFoil.value = s.foil;
  u.uMask.value = s.mask;
  u.uFoilStrength.value = s.foilStrength;
  u.uFoil2.value = s.foil2;
  u.uMask2.value = s.mask2;
  u.uFoil2Strength.value = s.foil2Strength;
  u.uComposite.value = s.composite;
  u.uEmboss.value = s.emboss;
  u.uBehind.value = s.behind ?? 0;
  u.uGlare.value = s.glare ?? 0.6;
  if (cardMM) u.uCardMM.value.set(cardMM.w, cardMM.h);
}

export const FOIL_GLSL = /* glsl */ `
  uniform int uFoil, uMask, uFoil2, uMask2, uComposite;
  uniform float uFoilStrength, uFoil2Strength, uEmboss, uBehind, uGlare;
  uniform vec2 uCardMM;
  // how much this point is the art's subject (0 the frame and the background); set by the art layers from the depth
  float f_subject = 0.0;
  // whether this point is the art (foilAll sets it): the aurora's sky goes only there
  float f_isArt = 0.0;
  // whether this point is a rules text box (the frame sets it): finishes ease off there, so the words stay readable
  float f_isBox = 0.0;
  const vec2 F_TEX = vec2(672.0, 936.0);
  float f_hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  vec2 f_hash22(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
  float f_noise(vec2 p) {
    vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(f_hash12(i), f_hash12(i + vec2(1, 0)), u.x), mix(f_hash12(i + vec2(0, 1)), f_hash12(i + vec2(1, 1)), u.x), u.y);
  }
  float f_hash13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
  float f_noise3(vec3 p) {
    vec3 i = floor(p), f = fract(p); vec3 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(f_hash13(i), f_hash13(i + vec3(1, 0, 0)), u.x), mix(f_hash13(i + vec3(0, 1, 0)), f_hash13(i + vec3(1, 1, 0)), u.x), u.y),
               mix(mix(f_hash13(i + vec3(0, 0, 1)), f_hash13(i + vec3(1, 0, 1)), u.x), mix(f_hash13(i + vec3(0, 1, 1)), f_hash13(i + vec3(1, 1, 1)), u.x), u.y), u.z);
  }
  float f_fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * f_noise(p); p *= 2.03; a *= 0.5; } return s; }
  vec3 spectrum(float t) { return 0.5 + 0.5 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67))); }
  float f_luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

  // what a finish reflects at this point (uv: the card, 0..1, y up), given the view, the surface normal and the light
  vec3 foilColor(int kind, vec2 uv, vec3 V, vec3 N, float lum, vec3 L, float T, out float amount) {
    vec3 R = reflect(-V, N);
    float sweep = dot(uv, vec2(0.75, 0.65)) - (0.75 + R.x * 1.4 + R.y * 1.1);
    float band = exp(-sweep * sweep * 22.0);
    float spec = pow(max(dot(reflect(-L, N), V), 0.0), 24.0);
    amount = 1.0;
    if (kind == 4 || kind == 8) { amount = 0.0; return vec3(0.0); }
    if (kind == 1) {
      float h = dot(uv, vec2(0.9, 0.55)) * 1.1 + R.x * 1.3 + R.y * 0.8;
      amount = 0.12 + band * 0.85 + spec * 0.5;
      return mix(spectrum(h), vec3(1.0), band * 0.35);
    }
    if (kind == 2) {
      float grain = f_noise(uv * F_TEX * 0.55) * 0.6 + f_noise(uv * F_TEX * 0.13) * 0.4;
      vec3 metal = mix(vec3(0.75, 0.72, 0.66), vec3(0.95, 0.86, 0.62), grain);
      amount = (0.22 + band * 0.55 + spec * 0.5) * (0.55 + 0.45 * grain) * (1.15 - lum * 0.6);
      return metal + spectrum(R.x * 0.6 + uv.y * 0.4) * 0.25;
    }
    if (kind == 3) {
      float w = dot(uv, vec2(1.0, 1.35));
      float flow = T * 0.35;
      float waves = sin(w * 30.0 - flow * 2.0 + R.x * 7.0) * 0.5 + 0.5;
      float swell = sin(w * 6.0 - flow + R.y * 3.0) * 0.5 + 0.5;
      vec3 c = spectrum(w * 1.6 + R.x * 1.8 + R.y * 1.2 + waves * 0.12);
      vec3 Nw = normalize(N + vec3(normalize(vec2(1.0, 1.35)) * cos(w * 30.0 - flow * 2.0 + R.x * 7.0) * 0.18, 0.0));
      float satin = pow(max(dot(reflect(-L, Nw), V), 0.0), 18.0);
      vec2 gp = uv * F_TEX / 5.0;
      vec2 cell = floor(gp);
      vec2 jitter = f_hash22(cell);
      vec3 Nf = normalize(N + vec3((jitter - 0.5) * 0.7, 0.0));
      float facing = pow(max(dot(reflect(-L, Nf), V), 0.0), 140.0);
      float dotShape = smoothstep(0.42, 0.0, length(fract(gp) - 0.25 - jitter * 0.5));
      float glitter = facing * dotShape * step(0.55, f_hash12(cell + 9.7)) * 3.0;
      amount = 0.22 + waves * swell * 0.45 + band * 0.7 + satin * 0.9 + glitter;
      return mix(c, vec3(1.0), clamp(satin * 0.35 + glitter * 0.6, 0.0, 1.0));
    }
    if (kind == 7) {
      vec2 g = uv * vec2(7.0, 9.8);
      vec2 cell = floor(g), f = fract(g);
      float d1 = 8.0, d2 = 8.0; vec2 id = vec2(0.0);
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        vec2 o = vec2(x, y); vec2 p = o + f_hash22(cell + o) - f; float d = dot(p, p);
        if (d < d1) { d2 = d1; d1 = d; id = cell + o; } else if (d < d2) { d2 = d; }
      }
      vec2 tilt = (f_hash22(id * 1.7) - 0.5) * 0.9;
      vec3 Ns = normalize(N + vec3(tilt, 0.0));
      vec3 Rs = reflect(-V, Ns);
      float shardFlash = pow(max(dot(reflect(-L, Ns), V), 0.0), 10.0);
      vec3 c = spectrum(f_hash12(id) + Rs.x * 1.2 + Rs.y * 0.7);
      float crack = 1.0 - smoothstep(0.0, 0.06, sqrt(d2) - sqrt(d1));
      amount = 0.1 + shardFlash * 1.2 + crack * (0.4 + band) + band * 0.25;
      return mix(c, vec3(1.0), crack * 0.7);
    }
    if (kind == 5) {
      vec2 sg = uv * F_TEX / 4.0;
      float star = step(0.992, f_hash12(floor(sg)));
      float twinkle = 0.5 + 0.5 * sin(T * 3.0 + f_hash12(floor(sg) + 7.0) * 30.0 + R.x * 20.0);
      float stars = star * twinkle * smoothstep(0.5, 0.0, length(fract(sg) - 0.5));
      vec3 neb = spectrum(f_fbm(uv * 3.0 + R.xy) + R.x * 0.5) * 0.6;
      amount = 0.18 + band * 0.35 + stars * 3.0;
      return mix(neb, vec3(1.0), clamp(stars * 3.0, 0.0, 1.0));
    }
    vec3 gold = mix(vec3(0.83, 0.62, 0.22), vec3(1.0, 0.93, 0.68), band);
    amount = 0.2 + band * 0.8 + spec * 0.7;
    return gold;
  }

  // ---- the supporter-style finishes -----------------------------------------------------------------------------
  // a broad soft glare that follows the view across the card, and a thin glow along the card's edge
  float f_glare(vec2 uv, vec3 V) {
    vec2 g = vec2(0.5) + vec2(V.x, V.y) * vec2(2.4, 2.0);
    vec2 d = (uv - g) * vec2(1.0, 0.72);
    return exp(-dot(d, d) * 10.0);
  }
  float f_edge(vec2 uv) { vec2 e = min(uv, 1.0 - uv) * uCardMM; return smoothstep(0.7, 0.0, min(e.x, e.y)); }
  // stars: a sparse field of points, each twinkling at its own pace (density: the share of cells with a star)
  float f_stars(vec2 uv, float T, float density) {
    vec2 sg = uv * uCardMM * 1.25;
    vec2 cell = floor(sg);
    float h = f_hash12(cell);
    vec2 o = f_hash22(cell + 3.1) * 0.6 + 0.2;
    float r = length(fract(sg) - o);
    float tw = 0.5 + 0.5 * sin(T * (1.2 + 2.6 * f_hash12(cell + 5.0)) + h * 40.0);
    return step(1.0 - density, h) * (0.35 + 0.65 * tw) * smoothstep(0.24, 0.0, r);
  }
  // glitter: tiny flakes, each tipped its own way, flashing as the card turns them to the light
  float f_glitter(vec2 uv, vec3 V, vec3 N, vec3 L, float T, float perMM, float density) {
    vec2 gp = uv * uCardMM * perMM;
    vec2 cell = floor(gp), j = f_hash22(cell);
    vec3 Nf = normalize(N + vec3((j - 0.5) * 1.1, 0.0));
    float facing = pow(max(dot(reflect(-L, Nf), V), 0.0), 50.0);
    float tw = 0.75 + 0.25 * sin(T * 2.0 + f_hash12(cell + 2.0) * 30.0);
    float shape = smoothstep(0.32, 0.0, length(fract(gp) - 0.2 - j * 0.6));
    return facing * tw * shape * step(1.0 - density, f_hash12(cell + 9.7));
  }
  // aurora: three curtains (violet low, blue, teal high), each a wavy lower edge with light streaming up from it in
  // fine vertical rays, each at its own depth (it shifts with the view by its own amount)
  vec3 f_aurora(vec2 uv, vec3 R, float T) {
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      vec2 p = uv + R.xy * (0.02 + 0.025 * fi);
      float edge = 0.26 + 0.25 * fi + 0.055 * sin(p.x * 5.0 + T * 0.22 + fi * 2.1)
                 + 0.07 * (f_noise(vec2(p.x * 2.6 + fi * 7.0, T * 0.1 + fi)) - 0.5);
      float d = p.y - edge;
      float rise = d > 0.0 ? exp(-d * (20.0 - fi * 4.0)) : exp(d * 90.0);
      float ray = f_noise(vec2(p.x * 80.0 + fi * 13.0, T * 0.3 + fi * 4.0));
      ray = 0.12 + 0.88 * ray * ray * ray;
      float flick = 0.55 + 0.45 * f_noise(vec2(p.x * 3.5 - T * 0.35, fi * 3.0 + T * 0.05));
      vec3 c = i == 0 ? vec3(0.6, 0.42, 1.0) : i == 1 ? vec3(0.32, 0.55, 1.0) : vec3(0.25, 0.95, 0.75);
      acc += c * rise * ray * flick * 0.85;
    }
    return acc;
  }

  // a supporter-style finish over this point: k is its strength times where it goes
  // (worked in display colours, sRGB, as the colours below are picked; col comes and goes linear)
  void applyFinish(inout vec3 col, int kind, float k, vec2 uv, vec3 V, vec3 N, float lum, vec3 L, float T) {
    vec3 lin = col;
    col = pow(max(col, 0.0), vec3(1.0 / 2.2));
    lum = f_luma(col);
    vec3 R = reflect(-V, N);
    float dark = 1.0 - smoothstep(0.06, 0.5, lum);
    float sweep = dot(uv, vec2(0.75, 0.65)) - (0.75 + R.x * 1.4 + R.y * 1.1);
    float band = exp(-sweep * sweep * 14.0);
    vec3 c, rim;
    if (kind == 9) {
      // ghost: the picture drained to a cold blue-grey, pale smoke drifting through its shadows, a pale sheen
      c = mix(vec3(0.04, 0.06, 0.085), vec3(0.8, 0.9, 1.0), smoothstep(0.0, 0.95, lum));
      vec2 q = uv * vec2(2.0, 2.8) + R.xy * 0.12;
      vec2 w = vec2(f_fbm(q + vec2(0.0, T * 0.02)), f_fbm(q + vec2(5.2, 1.3) - T * 0.015));
      float wisp = 1.0 - abs(f_fbm(q * 1.3 + w * 2.0) * 2.0 - 1.0);
      c += vec3(0.42, 0.58, 0.75) * pow(wisp, 5.0) * (0.25 + 0.6 * dark);
      c += vec3(0.6, 0.75, 0.92) * band * 0.22;
      rim = vec3(0.7, 0.85, 1.0);
    } else if (kind == 10) {
      // molten gold: the picture cast in gold (dark bronze to pale gold by its brightness), a gleam sweeping across,
      // warm flakes glinting out of its shadows
      c = mix(vec3(0.09, 0.045, 0.01), vec3(0.8, 0.53, 0.16), smoothstep(0.0, 0.55, lum));
      c = mix(c, vec3(1.0, 0.93, 0.68), smoothstep(0.55, 1.0, lum));
      c *= 1.0 + band * 0.75;
      float fl = f_glitter(uv, V, N, L, T, 1.4, 0.35);
      c += vec3(1.0, 0.8, 0.42) * fl * (0.5 + dark) * 1.6;
      c += vec3(1.0, 0.75, 0.35) * f_stars(uv, T * 0.5, 0.05) * dark * 0.35;
      rim = vec3(1.0, 0.78, 0.36);
    } else if (kind == 11) {
      // aurora: the shadows deepen to a night sky, with stars and curtains of light in them; the lit parts keep
      // their colours, touched by the aurora's light
      // the sky: the shadows, and (kept behind the subject) everything that isn't the subject
      float sky = max(dark * mix(0.35, 1.0, f_isArt), uBehind * (1.0 - f_subject) * 0.9 * f_isArt);
      vec3 a = f_aurora(uv, R, T);
      float st = f_stars(uv, T, 0.06);
      c = col * (1.0 - 0.62 * sky) * mix(vec3(1.0), vec3(0.62, 0.72, 1.0), sky);
      c += a * sky * 0.95 + a * 0.08 * (1.0 - sky);
      c += vec3(0.92, 0.96, 1.0) * st * sky * 1.5;
      rim = vec3(0.35, 0.85, 0.85);
    } else {
      // diamond: a violet cast, and fine facets (a Voronoi of tiny cut faces) each flashing its own hue as it turns
      vec2 g = uv * uCardMM * 1.1;
      vec2 cell = floor(g), f = fract(g);
      float d1 = 8.0; vec2 id = vec2(0.0);
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        vec2 o = vec2(x, y); vec2 p = o + f_hash22(cell + o) - f; float d = dot(p, p);
        if (d < d1) { d1 = d; id = cell + o; }
      }
      vec3 Ns = normalize(N + vec3((f_hash22(id * 1.7) - 0.5) * 0.8, 0.0));
      float flash = pow(max(dot(reflect(-L, Ns), V), 0.0), 18.0);
      float h = f_hash12(id + 4.0);
      vec3 pal = h < 0.45 ? vec3(0.78, 0.3, 1.0) : h < 0.8 ? vec3(1.0, 0.35, 0.75) : vec3(0.4, 0.85, 1.0);
      // the card keeps its own colours (a faint cool cast); the facets sparkle in them: each facet's colour is the
      // colour beneath it, a little richer, shifted part way toward its own prismatic hue
      vec3 ink = col / max(max(col.r, max(col.g, col.b)), 0.08);
      ink = clamp(mix(vec3(f_luma(ink)), ink, 1.35), 0.0, 1.0);
      vec3 facet = mix(ink, pal, 0.3);
      c = col * vec3(0.97, 0.95, 1.02) * (0.9 + 0.1 * (1.0 - dark)) + vec3(0.03, 0.01, 0.045) * dark;
      c += facet * (0.05 + flash * 0.75) * (0.45 + 0.55 * max(lum, 0.25));
      c += vec3(1.0) * f_glitter(uv, V, N, L, T, 2.2, 0.25) * 1.4;
      c *= 1.0 + band * 0.3;
      rim = mix(ink, vec3(0.9, 0.6, 1.0), 0.35);
    }
    float kk = clamp(k, 0.0, 1.0);
    col = mix(col, c, kk);
    col += vec3(1.0, 0.97, 0.93) * f_glare(uv, V) * uGlare * 0.4 * kk;
    col += rim * f_edge(uv) * (0.3 + 0.7 * band) * kk * 0.6;
    col = pow(max(col, 0.0), vec3(2.2));
  }

  // one finish: kind, where (mask 0..1) and how strongly; base is the ink, col what's built so far
  void applyFoil(inout vec3 col, vec3 base, int kind, float mask, float strength, vec2 uv, vec3 V, vec3 Ne, float lum, vec3 L, float T) {
    mask *= 1.0 - uBehind * f_subject;
    mask *= 1.0 - 0.6 * f_isBox;
    if (kind <= 0 || mask <= 0.001) return;
    if (kind >= 9) { applyFinish(col, kind, strength * mask, uv, V, Ne, lum, L, T); return; }
    float amount;
    vec3 f = foilColor(kind, uv, V, Ne, lum, L, T, amount);
    float k = clamp(amount * strength * mask, 0.0, 1.6);
    if (uComposite == 1) {
      col = 1.0 - (1.0 - col) * (1.0 - clamp(f * k * 0.6, 0.0, 1.0));
      col += f * max(k - 1.0, 0.0) * 0.4;
    } else {
      float through = smoothstep(0.06, 0.55, lum);
      vec3 R = reflect(-V, Ne);
      vec3 ink = base / max(max(base.r, max(base.g, base.b)), 0.08);
      vec3 metal = mix(ink, f, 0.55) * f;
      col = col * (1.0 - 0.12 * k * through) + base * metal * k * through * 1.35;
      float spark = pow(f_noise3(R * 26.0 + vec3(uv * 6.0, 0.0)), 9.0) * 6.0;
      col += f * spark * k * through * 0.45;
      float sp = pow(max(dot(reflect(-L, Ne), V), 0.0), 10.0);
      col += mix(f, vec3(1.0), 0.4) * sp * 0.22 * k * through;
      float rim = pow(1.0 - max(dot(V, Ne), 0.0), 3.0);
      col += f * rim * 0.18 * k;
    }
  }

  // where a finish goes: 0 whole card, 1 the frame (border, body, plates), 2 the frame's body alone, 3 the art,
  // 4 the name and type plates, 5 the art's bright areas
  float foilMask(int m, float isArt, float isFrame, float isBody, float isBar, float lum) {
    if (m == 1) return isFrame;
    if (m == 2) return isBody;
    if (m == 3) return isArt;
    if (m == 4) return isBar;
    if (m == 5) return isArt * smoothstep(0.55, 0.85, lum);
    return 1.0;
  }

  // both finishes over this point of a layer
  vec3 foilAll(vec3 base, vec2 uv, vec3 V, vec3 Ne, vec3 L, float T, float isArt, float isFrame, float isBody, float isBar) {
    float lum = f_luma(base);
    vec3 col = base;
    f_isArt = isArt;
    applyFoil(col, base, uFoil, foilMask(uMask, isArt, isFrame, isBody, isBar, lum), uFoilStrength, uv, V, Ne, lum, L, T);
    applyFoil(col, base, uFoil2, foilMask(uMask2, isArt, isFrame, isBody, isBar, lum), uFoil2Strength, uv, V, Ne, lum, L, T);
    return col;
  }
`;
