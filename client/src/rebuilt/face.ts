/**
 * The rebuilt card's face (Card Bling's 3D cards), from the shader lab's card builder: the card drawn from its data
 * rather than shown as Scryfall's printed image, on the card's own face mesh, in one shader:
 *
 *   frame   drawn by the shader from the layout's boxes (frame.js), lit by its own relief, its finish on its parts
 *   art     in its window, on a plane set back behind it (it shifts against the frame as the card tilts), with its
 *           real depth (Depth Anything V2, cards/prepare.ts) by parallax occlusion
 *   pop-out the art's subject (nearer than the depth's split, found per art) lifted onto the frame's plane, a little
 *           magnified, spilling over the frame with a shadow; behind it the clean plate (the art with the subject
 *           painted out), so tilting shows background rather than the subject twice
 *   finish  Card Bling's choice (foil.js), on the frame and the art, kept off the subject where the finish wants it
 *   words   text.js's canvases, baked into one texture per face, over everything
 *
 * The pop-out's settings are the lab's defaults: parallax 0.6, pop 1, the subject found automatically, patch fill.
 * Faces the builder can't make yet (split and flip cards, battles, tokens and the rest) stay printed.
 */

import * as THREE from 'three';
import type { CardState } from '../protocol';
import type { CardFinish } from '../settings';
import { cardJson } from '../scene/textures';
import { depthOf, ensurePlate, loadImage, plateOf, subjectThreshold, type Depth } from '../cards/prepare';
import { cardFromJson, setIcon, symbolImages } from './scryfall.js';
import { facePanels, layoutKind } from './layout.js';
import { drawFace, fontsReady } from './text.js';
import { FRAME_GLSL, GLSL_NOISE, frameKind, frameUniforms, setPanel } from './frame.js';
import { FOIL_GLSL, FOIL_UNIFORMS } from './foil.js';
import { CARD_FX_GLSL, CARD_VERT, cardUniforms } from './common.js';

/** each finish as the builder's foil settings: kind, where (0 whole card, 1 frame), strength, kept behind the subject */
const FINISHES: Record<CardFinish, { foil: number; mask: number; strength: number; behind: number }> = {
  none: { foil: 0, mask: 0, strength: 0, behind: 0 },
  rainbow: { foil: 1, mask: 0, strength: 0.85, behind: 0 },
  gold: { foil: 8, mask: 1, strength: 1, behind: 0 },
  ghost: { foil: 9, mask: 0, strength: 1, behind: 0 },
  aurora: { foil: 11, mask: 0, strength: 1, behind: 0.9 },
  diamond: { foil: 12, mask: 0, strength: 1, behind: 0.5 },
  molten: { foil: 10, mask: 0, strength: 1, behind: 0.15 },
};

// the depth and pop-out (the lab's defaults: "Art depth" 0.25, Parallax 0.6, Pop out 1)
const ART_DEPTH_MM = (0.02 + 0.25 * 0.35) / (2.5 / 63);
const GROW = 1 + 0.02 + 0.25 * 0.3;
const POM = 0.6;
const POP = 1;

/** the layouts the builder draws (one panel a face); everything else stays printed */
const LAYOUTS = new Set(['normal', 'transform', 'modal_dfc', 'adventure', 'saga', 'mutate', 'meld', 'prototype', 'leveler', 'class', 'case', 'host', 'augment']);

export interface FaceAssets {
  panel: any;
  kind: any;
  text: THREE.Texture;
  art: THREE.Texture | null;
  aspect: number;
  depth: THREE.Texture | null;
  threshold: number;
  plate: { map: THREE.Texture; depth: THREE.Texture } | null;
  /** the materials showing this face, to update when its depth or plate arrive */
  users: Set<THREE.ShaderMaterial>;
}

const faces = new Map<string, Promise<FaceAssets | null>>();

/** A face's assets, made once per printing and face (null: the builder can't make it; it stays printed). */
export function faceAssets(state: CardState): Promise<FaceAssets | null> {
  if (state.token || state.effect) return Promise.resolve(null);
  const key = `${state.set ?? ''}|${state.cn ?? ''}|${state.name}`;
  if (!faces.has(key)) faces.set(key, makeFace(state).catch((e) => { console.warn('rebuilt face', state.name, e); return null; }));
  return faces.get(key)!;
}

const plain = (s: string | undefined) => (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** the name and rules ink on a panel: dark on the modern plates; on the old frame's body, white on dark colours */
function inksFor(panel: any, kind: any) {
  if (panel.style !== 'old') return { name: '#121010', rules: '#121010' };
  const light = ['W', 'A', 'L', 'C', 'M'].includes(kind.a);
  return light ? { name: '#121010', rules: '#121010' } : { name: '#f4efe4', rules: '#121010', shadow: true };
}

async function makeFace(state: CardState): Promise<FaceAssets | null> {
  const json = await cardJson(state);
  if (!json || !LAYOUTS.has(json.layout)) return null;
  const card = cardFromJson(json);
  // the face shown: Forge names a double-faced card by the face that's up; an adventure is drawn whole
  const fi = card.layout === 'adventure' ? 0 : Math.max(0, card.faces.findIndex((f: any) => plain(f.name) === plain(state.name)));
  const face = card.faces[fi];
  if (/Battle/.test(face.type)) return null;
  const kind = layoutKind(card, face);
  const style = kind === 'normal' && (card.frame === '1993' || card.frame === '1997') ? 'old' : 'modern';
  const panels = facePanels(kind, style, face, card);
  if (panels.length !== 1) return null;
  const panel = panels[0];
  const fk = frameKind(panel.data);

  // the words (and symbols over them), baked once
  const texts = card.faces.flatMap((f: any) => [f.mana, f.oracle]);
  const [syms, icon] = await Promise.all([symbolImages(...texts), setIcon(card.set), fontsReady()]);
  const layer = drawFace(card, panels, { w: 63, h: 88 }, syms, icon, { inks: [inksFor(panel, fk)] });
  layer.words.getContext('2d')!.drawImage(layer.symbols, 0, 0);
  const text = new THREE.CanvasTexture(layer.words);
  text.colorSpace = THREE.SRGBColorSpace;
  text.anisotropy = 8;

  const assets: FaceAssets = { panel, kind: fk, text, art: null, aspect: 1.37, depth: null, threshold: 0.3, plate: null, users: new Set() };
  const url: string | null = face.art;
  if (url) {
    const img = await loadImage(url).catch(() => null);
    if (img) {
      const t = new THREE.Texture(img);
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 8;
      t.needsUpdate = true;
      assets.art = t;
      assets.aspect = img.width / img.height;
      // the depth and the plate follow when they're ready (the warm-up has usually made them already)
      void withDepth(assets, url);
    }
  }
  return assets;
}

/** the depth as a texture (rows turned over: an image texture's first row is its bottom) */
function depthTexture(d: Depth): THREE.Texture {
  const data = new Uint8Array(d.w * d.h);
  for (let y = 0; y < d.h; y++) data.set(d.d.subarray((d.h - 1 - y) * d.w, (d.h - y) * d.w), y * d.w);
  const t = new THREE.DataTexture(data, d.w, d.h, THREE.RedFormat, THREE.UnsignedByteType);
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

function blobTexture(blob: Blob, srgb: boolean): Promise<THREE.Texture> {
  const url = URL.createObjectURL(blob);
  return loadImage(url).then((img) => {
    URL.revokeObjectURL(url);
    const t = new THREE.Texture(img);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  });
}

async function withDepth(a: FaceAssets, url: string): Promise<void> {
  const depth = await depthOf(url).catch(() => null);
  if (!depth) return;
  a.depth = depthTexture(depth);
  a.threshold = subjectThreshold(depth);
  for (const m of a.users) applyMaps(m, a);
  let kept = await plateOf(url, depth);
  if (!kept) {
    await ensurePlate(url, depth).catch(() => null);
    kept = await plateOf(url, depth);
  }
  if (!kept) return;
  const [map, pd] = await Promise.all([blobTexture(kept.color, true), blobTexture(kept.depth, false)]);
  a.plate = { map, depth: pd };
  for (const m of a.users) applyMaps(m, a);
}

function applyMaps(m: THREE.ShaderMaterial, a: FaceAssets): void {
  const u = m.uniforms;
  u.uArt.value = a.art;
  u.uHasArt.value = a.art ? 1 : 0;
  u.uImgAspect.value = a.aspect;
  u.uDepth.value = a.depth;
  u.uHasDepth.value = a.depth ? 1 : 0;
  u.uThreshold.value = a.threshold;
  u.uClean.value = a.plate?.map ?? null;
  u.uCleanDepth.value = a.plate?.depth ?? null;
  u.uHasPlate.value = a.plate ? 1 : 0;
}

/** Shows a face's assets on a face material, with a finish. */
export function showFace(m: THREE.ShaderMaterial, a: FaceAssets, finish: CardFinish): void {
  const prev = m.userData.assets as FaceAssets | undefined;
  if (prev && prev !== a) prev.users.delete(m);
  m.userData.assets = a;
  a.users.add(m);
  const u = m.uniforms;
  setPanel(u, a.panel, a.kind);
  u.uText.value = a.text;
  const w = a.panel.windows[0];
  if (w) u.uArtWin.value.set(w.x, w.y, w.w, w.h);
  applyMaps(m, a);
  setFinish(m, finish);
}

export function setFinish(m: THREE.ShaderMaterial, finish: CardFinish): void {
  const f = FINISHES[finish];
  const u = m.uniforms;
  u.uFoil.value = f.foil;
  u.uMask.value = f.mask;
  u.uFoilStrength.value = f.strength;
  u.uBehind.value = f.behind;
}

/** A face material stops showing its face (the card is gone, or printed again). */
export function releaseFace(m: THREE.ShaderMaterial): void {
  (m.userData.assets as FaceAssets | undefined)?.users.delete(m);
  m.userData.assets = undefined;
}

/** The face material (one per card object: the dissolve, phase and tint are its own). shared: the card's dissolve. */
export function faceMaterial(shared: any): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...cardUniforms(shared),
      ...frameUniforms(),
      ...FOIL_UNIFORMS(),
      uText: { value: null }, uArt: { value: null }, uDepth: { value: null }, uClean: { value: null }, uCleanDepth: { value: null },
      uHasArt: { value: 0 }, uHasDepth: { value: 0 }, uHasPlate: { value: 0 },
      uImgAspect: { value: 1.37 }, uArtWin: { value: new THREE.Vector4(5, 10.1, 53, 38.9) },
      uArtDepthMM: { value: ART_DEPTH_MM }, uGrow: { value: GROW }, uPom: { value: POM }, uPop: { value: POP }, uThreshold: { value: 0.3 },
    },
    vertexShader: CARD_VERT,
    fragmentShader: FRAG,
  });
}

const FRAG = /* glsl */ `
  uniform float uTime;
  uniform sampler2D uText, uArt, uDepth, uClean, uCleanDepth;
  uniform float uHasArt, uHasDepth, uHasPlate, uImgAspect, uArtDepthMM, uGrow, uPom, uPop, uThreshold;
  uniform vec4 uArtWin;
  varying vec2 vUv; varying vec3 vView, vLight;
  ${GLSL_NOISE}
  ${FOIL_GLSL}
  ${FRAME_GLSL}
  ${CARD_FX_GLSL}

  // the art behind the window: the clean plate (uClean, and its depth) when there is one, else the art itself
  float depthBehind(vec2 c) { c = clamp(c, 0.0, 1.0); return uHasPlate > 0.5 ? texture2D(uCleanDepth, c).r : texture2D(uDepth, c).r; }
  vec3 artBehind(vec2 c) { c = clamp(c, 0.0, 1.0); return uHasPlate > 0.5 ? texture2D(uClean, c).rgb : texture2D(uArt, c).rgb; }
  // the art's own depth, for finding its subject
  float nearMask(vec2 c) {
    if (c.x < 0.0 || c.y < 0.0 || c.x > 1.0 || c.y > 1.0) return 0.0;
    return smoothstep(uThreshold + 0.06, uThreshold - 0.02, texture2D(uDepth, c).r);
  }
  // a point on the card (mm) to the art's coordinates (y up) as its plane shows it face on, magnified about the
  // window's centre, the art covering the window
  vec2 artCoord(vec2 mm, float mag) {
    vec2 w = (mm - (uArtWin.xy + uArtWin.zw * 0.5)) / uArtWin.zw / uGrow / mag;
    float aspect = uArtWin.z / uArtWin.w;
    if (aspect > uImgAspect) w.y *= uImgAspect / aspect; else w.x *= aspect / uImgAspect;
    return vec2(w.x + 0.5, 0.5 - w.y);
  }

  // the art seen through its window: its plane set back behind the frame, and its depth by parallax occlusion
  vec3 artInWindow(vec2 mm, vec3 V, out float subj) {
    vec2 c = artCoord(mm + vec2(-V.x, V.y) / max(V.z, 0.3) * uArtDepthMM, 1.0);
    if (uHasDepth > 0.5 && uPom > 0.0) {
      float aspect = uArtWin.z / uArtWin.w;
      vec2 dir = -V.xy / max(V.z, 0.3) * uPom * vec2(1.0, aspect) * 0.07;
      float steps = mix(16.0, 40.0, clamp(length(V.xy) * 1.5, 0.0, 1.0));
      vec2 dc = dir / steps;
      float layer = 0.0, dl = 1.0 / steps;
      float d = depthBehind(c);
      vec2 prev = c; float prevD = d, prevL = 0.0;
      for (int i = 0; i < 40; i++) {
        if (float(i) >= steps || layer >= d) break;
        prev = c; prevD = d; prevL = layer;
        c += dc; layer += dl; d = depthBehind(c);
      }
      float after = d - layer, before = prevD - prevL;
      c = mix(prev, c, clamp(before / max(before - after, 1e-4), 0.0, 1.0));
    }
    subj = uHasDepth > 0.5 ? smoothstep(uThreshold + 0.06, uThreshold - 0.02, depthBehind(c)) : 0.0;
    return artBehind(c);
  }

  void main() {
    // millimetres from the card's top left
    vec2 mm = vec2(vUv.x * uSize.x, (1.0 - vUv.y) * uSize.y);
    vec2 cuv = vec2(mm.x / uCardMM.x, 1.0 - mm.y / uCardMM.y);
    vec3 V = normalize(vView), L = normalize(vLight);
    float T = uTime;
    float part;
    vec4 fr = frameShade(mm, V, L, T, part);
    vec3 col = fr.rgb;
    if (fr.a < 0.999) {
      vec3 behind = vec3(0.02);
      if (uHasArt > 0.5) {
        float subj;
        behind = artInWindow(mm, V, subj);
        f_subject = subj;
        behind = foilAll(behind, cuv, V, vec3(0.0, 0.0, 1.0), L, T, 1.0, 0.0, 0.0, 0.0);
        f_subject = 0.0;
      }
      col = mix(behind, fr.rgb, fr.a);
    }
    // the subject out of its window: over the frame (more room above it, none below, where the type line is)
    if (uHasArt > 0.5 && uHasDepth > 0.5 && uPop > 0.01) {
      float mag = 1.0 + 0.07 * uPop;
      vec2 c = artCoord(mm, mag);
      float on = smoothstep(0.0, 0.05, uPop);
      float m = nearMask(c) * on;
      vec2 q = abs(mm - (uArtWin.xy + uArtWin.zw * 0.5)) - uArtWin.zw * 0.5;
      float outside = max(q.x, q.y);
      m *= smoothstep(1.0 + 5.0 * uPop, 0.0, outside);
      float inRect = step(uArtWin.x - 3.0, mm.x) * step(mm.x, uArtWin.x + uArtWin.z + 3.0) * step(uArtWin.y - 6.0, mm.y) * step(mm.y, uArtWin.y + uArtWin.w);
      m *= inRect;
      // its shadow on the frame: the mask a little away from the light
      vec2 sh = artCoord(mm + normalize(L.xy + 1e-4) * vec2(1.0, -1.0) * 1.1 * uPop, mag);
      float s = nearMask(sh) * (1.0 - m) * step(0.0, outside) * 0.45 * on * inRect;
      col *= 1.0 - s;
      if (m > 0.003) {
        vec3 sc = texture2D(uArt, clamp(c, 0.0, 1.0)).rgb;
        f_subject = 1.0;
        sc = foilAll(sc, cuv, V, vec3(0.0, 0.0, 1.0), L, T, 1.0, 0.0, 0.0, 0.0);
        f_subject = 0.0;
        col = mix(col, sc, m);
      }
    }
    // the words over everything
    vec4 t = texture2D(uText, vUv);
    col = mix(col, t.rgb, t.a);
    float alpha = 1.0;
    cardFx(col, alpha, vUv);
    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;
