// The rebuilt card's frame, from the shader lab's card builder (shader-lab/src/builder/frame.js): drawn entirely in the
// shader from a panel's boxes (signed distances in millimetres), so every part is exact and resolution-free: the black
// border, the coloured body (each colour its own procedural surface), raised plates with pinlines, text boxes, and
// holes for the art. Its relief gives the normal the light and the finishes use, and its parts are the finishes' masks.
// Here it is a function (frameShade) the card face's shader (face.ts) calls, rather than a material of its own.

import * as THREE from 'three';

/** frame colours (body, plates, text box) and surface, by colour; multicoloured cards are gold or split */
export const PALETTE = {
  W: { body: '#d8d1b9', plate: '#f4f0df', box: '#f1ede2', tex: 0 },
  U: { body: '#1f68ad', plate: '#bcd4e8', box: '#dbe4ec', tex: 1 },
  B: { body: '#2e2a28', plate: '#b1a9a3', box: '#d2ccc7', tex: 2 },
  R: { body: '#c23b28', plate: '#f0c8ae', box: '#eedcd0', tex: 3 },
  G: { body: '#2c6b3d', plate: '#bfd1b4', box: '#d8decc', tex: 4 },
  M: { body: '#c4a253', plate: '#ecdba6', box: '#efe6c9', tex: 5 },
  A: { body: '#97a2aa', plate: '#d5dade', box: '#e0e3e4', tex: 6 },
  L: { body: '#8b765c', plate: '#d9cbb3', box: '#e5dccb', tex: 7 },
  C: { body: '#b6b3ae', plate: '#dedbd6', box: '#e6e3df', tex: 8 },
};

/**
 * Which frame a face wears: one colour; two as a gold body with plates blending between them, or (hybrid mana) a
 * body split between them; three or more gold; else artifact, land or colourless.
 */
export function frameKind(face) {
  const cols = face.colors ?? [];
  const hybrid = /\{[WUBRG]\/[WUBRG]\}/.test(face.mana ?? '');
  if (cols.length === 1) return { a: cols[0] };
  if (cols.length === 2) return hybrid ? { a: cols[0], b: cols[1], split: 2 } : { a: 'M', b: 'M', plates: cols, split: 1 };
  if (cols.length > 2) return { a: 'M' };
  if (/Land/.test(face.type)) return { a: 'L' };
  if (/Artifact/.test(face.type)) return { a: 'A' };
  return { a: 'C' };
}

export const GLSL_NOISE = /* glsl */ `
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  vec2 hash2(vec2 p) { return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * noise(p); p = p * 2.03 + 7.1; a *= 0.5; } return s; }
  // distance to the nearest cell point, and to the cell edge (cracks, leaf cells, hammered facets)
  vec2 voronoi(vec2 p) {
    vec2 n = floor(p), f = fract(p); float d1 = 8.0, d2 = 8.0;
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j)); vec2 o = hash2(n + g);
      float d = length(g + o - f);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
    }
    return vec2(d1, d2 - d1);
  }
  vec3 hue(float h) { return clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0); }
`;

const MAX_PLATES = 6, MAX_BOXES = 9, MAX_WIN = 2;
const v4 = (b) => new THREE.Vector4(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2);

/** the frame's uniforms (merge with FOIL_UNIFORMS) */
export const frameUniforms = () => ({
      uSize: { value: new THREE.Vector2(63, 88) }, uOutline: { value: new THREE.Vector4() }, uCornerR: { value: 3 },
      uBody: { value: new THREE.Vector4() }, uBodyR: { value: 1.4 },
      uWin: { value: Array.from({ length: MAX_WIN }, () => new THREE.Vector4()) }, uWinN: { value: 0 },
      uPlate: { value: Array.from({ length: MAX_PLATES }, () => new THREE.Vector4()) }, uPlateR: { value: new Array(MAX_PLATES).fill(1.5) }, uPlateN: { value: 0 },
      uBox: { value: Array.from({ length: MAX_BOXES }, () => new THREE.Vector4()) }, uBoxP: { value: Array.from({ length: MAX_BOXES }, () => new THREE.Vector2(1, 0)) }, uBoxN: { value: 0 },
      uStyle: { value: 0 },
      uBodyCol: { value: new THREE.Color() }, uBodyCol2: { value: new THREE.Color() },
      uPlateCol: { value: new THREE.Color() }, uPlateCol2: { value: new THREE.Color() },
      uBoxCol: { value: new THREE.Color() }, uSplit: { value: 0 }, uTexA: { value: 0 }, uTexB: { value: 0 },
      uAt: { value: new THREE.Vector2() },
});

/**
 * The frame's GLSL (needs GLSL_NOISE and FOIL_GLSL before it): frameShade(p, V, Lt, T, part) is the frame's colour
 * (linear) and opacity at p, millimetres from the panel's top left; part is 0 border, 1 body, 2 plate, 3 text box,
 * 4 art window. V and Lt: toward the eye and the light, in the card's own space.
 */
export const FRAME_GLSL = /* glsl */ `
      #define MAX_PLATES ${MAX_PLATES}
      #define MAX_BOXES ${MAX_BOXES}
      #define MAX_WIN ${MAX_WIN}
      uniform vec2 uSize; uniform vec4 uOutline; uniform float uCornerR;
      uniform vec4 uBody; uniform float uBodyR;
      uniform vec4 uWin[MAX_WIN]; uniform int uWinN;
      uniform vec4 uPlate[MAX_PLATES]; uniform float uPlateR[MAX_PLATES]; uniform int uPlateN;
      uniform vec4 uBox[MAX_BOXES]; uniform vec2 uBoxP[MAX_BOXES]; uniform int uBoxN;
      uniform float uStyle;
      uniform vec3 uBodyCol, uBodyCol2, uPlateCol, uPlateCol2, uBoxCol;
      uniform float uSplit, uTexA, uTexB;
      const float uBorderless = float(FRAME);  // compiled in (face.ts showFace): 0 bordered, 1 borderless, 2 full art
      uniform vec2 uAt;
      float sdBox(vec2 p, vec4 b, float r) { vec2 q = abs(p - b.xy) - (b.zw - r); return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
      float plates(vec2 p) {
        float s = 1e3;
        for (int i = 0; i < MAX_PLATES; i++) { if (i >= uPlateN) break; s = min(s, sdBox(p, uPlate[i], uPlateR[i])); }
        return s;
      }
      float windows(vec2 p) {
        float s = 1e3;
        for (int i = 0; i < MAX_WIN; i++) { if (i >= uWinN) break; s = min(s, sdBox(p, uWin[i], 0.05)); }
        return s;
      }
      // the nearest text box: its distance, and its opacity and shade
      float boxes(vec2 p, out vec2 props) {
        float s = 1e3; props = vec2(1.0, 0.0);
        for (int i = 0; i < MAX_BOXES; i++) { if (i >= uBoxN) break; float d = sdBox(p, uBox[i], 0.2); if (d < s) { s = d; props = uBoxP[i]; } }
        return s;
      }
      // the relief, in millimetres: the border lowest, the body a step up, text boxes a touch down into it (the old
      // frame's deeper, bevelled), the windows sunk, the plates raised with a rounded bevel
      float height(vec2 p) {
        float old = uStyle;
        float h = 0.45 * smoothstep(0.3, -0.3, sdBox(p, uBody, uBodyR));
        float bevel = mix(0.25, 0.9, old);
        h -= mix(0.35, 0.55, old) * smoothstep(bevel, -bevel, windows(p)) * (1.0 - uBorderless);
        vec2 bp; float b = boxes(p, bp);
        float bb = mix(0.2, 0.7, old);
        h -= mix(0.08, 0.4, old) * smoothstep(bb, -bb, b);
        float pl = plates(p);
        h += 0.4 * (1.0 - smoothstep(-0.55, 0.0, pl)) + 0.12 * smoothstep(0.25, -0.25, pl);
        return h;
      }
      // each colour's surface over its base colour
      vec3 surface(float k, vec2 p, vec3 base) {
        if (k < 0.5) {            // white: pale, softly clouded marble with faint grey veins
          float m = fbm(p * 0.25 + fbm(p * 0.3) * 2.0);
          float vein = smoothstep(0.03, 0.0, abs(fract(m * 4.0) - 0.5) - 0.45);
          return base * (0.9 + 0.18 * m) * (1.0 - 0.12 * vein);
        } else if (k < 1.5) {     // blue: water, domain-warped ripples with light caustic lines
          vec2 q = p * 0.22 + vec2(fbm(p * 0.2), fbm(p * 0.2 + 5.0)) * 1.6;
          float r = 0.5 + 0.5 * sin(q.x * 6.0 + q.y * 3.0 + fbm(q * 2.0) * 4.0);
          float caustic = pow(1.0 - voronoi(p * 0.35 + q).y, 8.0);
          return base * (0.78 + 0.3 * r) + vec3(0.1, 0.16, 0.22) * caustic;
        } else if (k < 2.5) {     // black: dark rough stone, cracked
          vec2 v = voronoi(p * 0.32 + fbm(p * 0.4));
          float crack = smoothstep(0.06, 0.0, v.y);
          return base * (0.75 + 0.5 * fbm(p * 0.8)) * (1.0 - 0.6 * crack) + vec3(0.02) * noise(p * 6.0);
        } else if (k < 3.5) {     // red: molten rock, bright veins through a darker crust
          float f = fbm(p * 0.28 + fbm(p * 0.35) * 2.5);
          float vein = pow(1.0 - abs(f * 2.0 - 1.0), 10.0);
          return base * (0.68 + 0.36 * f) + vec3(0.45, 0.16, 0.02) * vein;
        } else if (k < 4.5) {     // green: bark grain running down, with leafy cells
          float grain = fbm(vec2(p.x * 1.4, p.y * 0.12));
          float leaf = smoothstep(0.1, 0.0, voronoi(p * 0.45).y);
          return base * (0.75 + 0.42 * grain) * (1.0 - 0.18 * leaf);
        } else if (k < 5.5) {     // gold: hammered leaf, its facets catching the light differently
          vec2 v = voronoi(p * 0.7);
          float facet = hash(floor(p * 0.7 + v.x));
          return base * (0.85 + 0.25 * facet + 0.1 * fbm(p)) * (1.0 - 0.15 * smoothstep(0.05, 0.0, v.y));
        } else if (k < 6.5) {     // artifact: brushed metal, fine streaks across
          float brush = noise(vec2(p.x * 0.3, p.y * 12.0)) * 0.6 + noise(vec2(p.x * 0.1, p.y * 40.0)) * 0.4;
          return base * (0.85 + 0.25 * brush);
        } else if (k < 7.5) {     // land: earth, speckled, faintly banded
          float strata = 0.5 + 0.5 * sin(p.y * 0.9 + fbm(p * 0.3) * 4.0);
          return base * (0.8 + 0.18 * strata + 0.12 * (noise(p * 5.0) - 0.5));
        }
        return base * (0.88 + 0.2 * fbm(p * 0.5));   // colourless: smooth grey stone
      }
      vec4 frameShade(vec2 p, vec3 V, vec3 Lt, float T, out float part) {
        part = 0.0;  // 0 border, 1 body, 2 plate, 3 text box, 4 art window
        // full art: no frame at all (no border, bars or boxes); the art runs to the card's edge
        if (uBorderless > 1.5) return vec4(0.0);
        float body = sdBox(p, uBody, uBodyR), win = windows(p), pl = plates(p);
        vec2 bp; float bx = boxes(p, bp);
        bool bare = pl >= 0.0 && bx >= 0.0;
        // nothing of the frame here (an art window, or a borderless card's body): worked out no further
        if (bare && win < 0.0) { part = 4.0; return vec4(0.0); }
        if (bare && body < 0.0 && uBorderless > 0.5) { part = 1.0; return vec4(0.0); }
        float e = 0.08, h0 = height(p);
        vec3 N = normalize(vec3(-(height(p + vec2(e, 0.0)) - h0) / e, (height(p + vec2(0.0, e)) - h0) / e, 1.0));
        vec3 H = normalize(Lt + V);

        // ---- the parts' colours
        // a hybrid frame splits its body down the middle; a gold two-colour frame blends its plates
        float split = uSplit > 1.5 ? smoothstep(-1.5, 1.5, p.x - uSize.x * 0.5) : 0.0;
        float plateSplit = uSplit > 0.5 ? smoothstep(uSize.x * 0.15, uSize.x * 0.85, p.x) : 0.0;
        vec3 col = vec3(0.0055, 0.0052, 0.005) * (0.85 + 0.3 * noise(p * 3.0));
        float alpha = 1.0;
        // (under a plate or a text box the body doesn't show)
        if (body < 0.0 && bare) {
          col = split < 1.0 ? surface(uTexA, p, uBodyCol) : vec3(0.0);
          if (split > 0.0) col = mix(col, surface(uTexB, p, uBodyCol2), split);
          col *= 1.0 - mix(0.18, 0.1, uStyle) * smoothstep(-2.5, 0.0, body);
          part = 1.0;
        }
        // the windows' lip just outside them: a dark line (modern), a bevelled edge (old)
        float lip = step(0.0, win) * step(body, 0.0);
        col *= 1.0 - mix(0.65 * smoothstep(0.55, 0.0, win), 0.35 * smoothstep(0.9, 0.0, win), uStyle) * lip;
        if (bx < 0.0) {
          // a text box: pale parchment (shade 1 a little darker: an adventure's page, alternate ability rows), a fine
          // dark line round its edge
          col = uBoxCol * (0.94 + 0.09 * fbm(p * 0.8 + 11.0)) * (1.0 - 0.12 * bp.y);
          col *= 1.0 - mix(0.5, 0.3, uStyle) * smoothstep(-0.28, -0.05, bx);
          part = 3.0;
          alpha = bp.x * (uBorderless > 0.5 ? 0.82 : 1.0);
        }
        if (pl < 0.0) {
          vec3 c = mix(uPlateCol, uPlateCol2, plateSplit) * (0.93 + 0.1 * fbm(p * 0.7 + 5.0));
          vec3 pin = mix(uBodyCol, uBodyCol2, split) * 0.75;
          col = mix(c, pin, smoothstep(-0.42, -0.24, pl));
          col *= 1.0 - 0.7 * smoothstep(-0.12, 0.0, pl);
          part = 2.0;
          alpha = uBorderless > 0.5 ? 0.88 : 1.0;
        }

        // ---- the light: soft diffuse off the relief, a low-gloss sheen on the plates and boxes
        float diff = 0.62 + 0.5 * max(dot(N, Lt), 0.0);
        float gloss = part >= 2.0 && part <= 3.0 ? 0.18 : part == 0.0 ? 0.3 : 0.1;
        float spec = pow(max(dot(N, H), 0.0), part == 0.0 ? 60.0 : 28.0) * gloss;
        col = col * diff + spec;

        // ---- foil (foil.js), on exact parts, the relief as its normal (emboss steepens it); the card's own uv
        vec2 cuv = vec2((uAt.x + p.x) / uCardMM.x, 1.0 - (uAt.y + p.y) / uCardMM.y);
        vec3 Ne = normalize(vec3(N.xy * (1.0 + 4.0 * uEmboss), N.z));
        float isFrame = part <= 2.0 ? 1.0 : 0.0, isBody = part == 1.0 ? 1.0 : 0.0, isBar = part == 2.0 ? 1.0 : 0.0;
        f_isBox = part == 3.0 ? 1.0 : 0.0;
        col = foilAll(col, cuv, V, Ne, Lt, T, 0.0, isFrame, isBody, isBar);
        f_isBox = 0.0;
        // polished gold: the frame's relief as metal (GGX-style), mirroring a soft sky
        for (int k = 0; k < 2; k++) {
          int kind = k == 0 ? uFoil : uFoil2;
          if (kind != 8) continue;
          float m = foilMask(k == 0 ? uMask : uMask2, 0.0, isFrame, isBody, isBar, 0.5);
          float amt = k == 0 ? uFoilStrength : uFoil2Strength;
          vec3 F0 = vec3(1.0, 0.76, 0.33);
          float nv = max(dot(Ne, V), 0.0);
          vec3 Fr = F0 + (1.0 - F0) * pow(1.0 - nv, 5.0);
          vec3 R = reflect(-V, Ne);
          vec3 sky = mix(vec3(0.25, 0.18, 0.1), vec3(1.0, 0.95, 0.85), smoothstep(-0.3, 0.9, R.y));
          float wear = 0.85 + 0.3 * fbm(p * 0.5 + 9.0);
          vec3 gold = Fr * sky * wear + pow(max(dot(Ne, H), 0.0), 90.0) * 1.2;
          col = mix(col, gold * (0.6 + 0.6 * dot(col, vec3(0.33))), clamp(amt, 0.0, 1.0) * m);
        }

        return vec4(col, alpha);
      }
`;

/** Sets a frame material's boxes and colours for a panel. kind: frameKind's (or an override). */
export function setPanel(u, panel, kind) {
  u.uSize.value.set(panel.w, panel.h);
  u.uOutline.value.copy(v4(panel.outline));
  u.uCornerR.value = panel.outline.r;
  u.uBody.value.copy(v4(panel.body));
  u.uBodyR.value = panel.body.r;
  u.uWinN.value = panel.windows.length;
  panel.windows.forEach((b, i) => u.uWin.value[i].copy(v4(b)));
  u.uPlateN.value = panel.plates.length;
  panel.plates.forEach((b, i) => { u.uPlate.value[i].copy(v4(b)); u.uPlateR.value[i] = b.r; });
  u.uBoxN.value = panel.boxes.length;
  panel.boxes.forEach((b, i) => { u.uBox.value[i].copy(v4(b)); u.uBoxP.value[i].set(b.a, b.shade); });
  u.uStyle.value = panel.style === 'old' ? 1 : 0;
  u.uAt.value.set(panel.at.x, panel.at.y);
  const A = PALETTE[kind.a], B = PALETTE[kind.b ?? kind.a];
  u.uBodyCol.value.set(A.body);
  u.uBodyCol2.value.set(B.body);
  u.uTexA.value = A.tex;
  u.uTexB.value = B.tex;
  u.uBoxCol.value.set(kind.split === 2 ? mixHex(A.box, B.box) : A.box);
  const pa = kind.plates ? PALETTE[kind.plates[0]] : A, pb = kind.plates ? PALETTE[kind.plates[1]] : B;
  u.uPlateCol.value.set(pa.plate);
  u.uPlateCol2.value.set(pb.plate);
  u.uSplit.value = kind.split ?? 0;
}

function mixHex(a, b) {
  return '#' + new THREE.Color(a).lerp(new THREE.Color(b), 0.5).getHexString();
}

