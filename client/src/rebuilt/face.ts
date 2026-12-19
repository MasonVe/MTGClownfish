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
 * Three frames (Card Bling): bordered (all of the above), borderless (the art under the whole card, the bars and text
 * box frosted glass over it) and full art (no frame at all: the words pale on the picture, which darkens under them).
 * The pop-out (bordered only: elsewhere there's no frame to break) uses the lab's defaults: parallax 0.6, pop 1, the
 * subject found automatically, patch fill.
 * Faces the builder can't make yet (split and flip cards, battles, tokens and the rest) stay printed.
 */

import * as THREE from 'three';
import type { CardState } from '../protocol';
import type { CardFinish, CardFinishOn, CardFrame } from '../settings';
import { cardJson, cleanText } from '../scene/textures';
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

/** how a face is shown: Card Bling's finish, where it goes and the frame */
export interface Look { finish: CardFinish; on: CardFinishOn; frame: CardFrame }

export interface FaceAssets {
  panel: any;
  kind: any;
  /** the words, baked for a frame (full art's are pale with a shadow; made the first time they're wanted) */
  text: (fullArt: boolean) => THREE.Texture;
  art: THREE.Texture | null;
  aspect: number;
  depth: THREE.Texture | null;
  threshold: number;
  plate: { map: THREE.Texture; depth: THREE.Texture } | null;
  /** the materials showing this face, to update when its depth or plate arrive */
  users: Set<THREE.ShaderMaterial>;
  /** the art, for making its clean plate */
  url: string | null;
  /** settles once its depth is in (or couldn't be made) */
  ready: Promise<void>;
  /** the same for its clean plate, once a look has wanted it (faceReady) */
  plateReady: Promise<void> | null;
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
function inksFor(panel: any, kind: any, fullArt: boolean) {
  // full art: the words straight on the picture, pale with a dark shadow
  if (fullArt) return { name: '#f7f2e8', rules: '#f2ede2', shadow: true, rulesShadow: true, pt: '#f7f2e8' };
  if (panel.style !== 'old') return { name: '#121010', rules: '#121010' };
  const light = ['W', 'A', 'L', 'C', 'M'].includes(kind.a);
  return light ? { name: '#121010', rules: '#121010' } : { name: '#f4efe4', rules: '#121010', shadow: true };
}

/**
 * A card object in Scryfall's shape from the game's own card data (Forge's), for a card Scryfall has nothing for here
 * (never seen, and Scryfall down): its name, cost, type line, rules text, power and toughness, colours. No art.
 */
function localCardJson(state: CardState): any | null {
  if (!state.name || !state.typeLine) return null;
  const colors = [...new Set((state.colors ?? '').toUpperCase().replace(/[^WUBRG]/g, ''))];
  const body = /Creature|Vehicle/.test(state.typeLine);
  return {
    layout: 'normal',
    name: state.name,
    mana_cost: state.manaCost ?? '',
    type_line: state.typeLine.replace(/\s+-\s+/, ' — '),
    oracle_text: (state.text ?? '').split(/\r?\n/).map((l) => cleanText(l)).filter(Boolean).join('\n'),
    flavor_text: '',
    power: body && state.basePower != null ? String(state.basePower) : body && state.power != null ? String(state.power) : null,
    toughness: body && state.baseToughness != null ? String(state.baseToughness) : body && state.toughness != null ? String(state.toughness) : null,
    loyalty: state.loyalty ?? null,
    colors,
    rarity: 'common',
    set: (state.set ?? '').toLowerCase(),
    collector_number: state.cn ?? '',
    frame: '2015',
    lang: 'en',
    artist: '',
  };
}

async function makeFace(state: CardState): Promise<FaceAssets | null> {
  // Scryfall's card, or (none to be had) one from the game's own data
  return buildFace(state, (await cardJson(state)) ?? localCardJson(state));
}

const abilityFaces = new Map<string, Promise<FaceAssets | null>>();
/**
 * An ability or trigger on the stack drawn as a card of its source's: the source's frame, name and art, with the kind
 * of ability in the type line and what it does in the text box (no cost, no power and toughness). Null when the
 * source can't be drawn this way (a token, an effect, a layout the rebuilt cards don't draw).
 */
export function abilityFaceAssets(source: CardState, kind: string, text: string): Promise<FaceAssets | null> {
  if (source.token || source.effect) return Promise.resolve(null);
  const key = `${source.set ?? ''}|${source.cn ?? ''}|${source.name}|${kind}|${text}`;
  if (!abilityFaces.has(key)) {
    abilityFaces.set(key, (async () => {
      const json = (await cardJson(source)) ?? localCardJson(source);
      if (!json) return null;
      // the face it comes from, as a card of its own
      const faces: any[] = json.card_faces ?? [];
      const f = faces.find((x) => plain(x.name) === plain(source.name)) ?? faces[0];
      const one = f ? { ...json, ...f, layout: 'normal', card_faces: undefined, image_uris: f.image_uris ?? json.image_uris, colors: f.colors ?? json.colors } : { ...json, layout: 'normal' };
      return buildFace({ ...source, name: one.name }, { ...one, mana_cost: '', type_line: kind, oracle_text: text, flavor_text: '', power: null, toughness: null, loyalty: null, defense: null });
    })().catch((e) => { console.warn('ability face', source.name, e); return null; }));
  }
  return abilityFaces.get(key)!;
}

async function buildFace(state: CardState, json: any): Promise<FaceAssets | null> {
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
  const baked = new Map<boolean, THREE.Texture>();
  const text = (fullArt: boolean) => {
    if (!baked.has(fullArt)) {
      const layer = drawFace(card, panels, { w: 63, h: 88 }, syms, icon, { inks: [inksFor(panel, fk, fullArt)] });
      layer.words.getContext('2d')!.drawImage(layer.symbols, 0, 0);
      const t = new THREE.CanvasTexture(layer.words);
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 8;
      baked.set(fullArt, t);
    }
    return baked.get(fullArt)!;
  };

  const assets: FaceAssets = { panel, kind: fk, text, art: null, aspect: 1.37, depth: null, threshold: 0.3, plate: null, users: new Set(), url: null, ready: Promise.resolve(), plateReady: null };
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
      // the depth follows when it's ready (the warm-up has usually made it already); the plate when a look wants it
      assets.url = url;
      assets.ready = withDepth(assets, url).catch(() => {});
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
}

/**
 * Settles once everything this look shows of a face is in. The clean plate is only for the pop-out, which only a
 * bordered card has: the other frames never make or load one (it's the slowest part of preparing an art).
 */
export function faceReady(a: FaceAssets, look: Look): Promise<void> {
  if (look.frame !== 'bordered' || !a.url) return a.ready;
  return (a.plateReady ??= a.ready.then(() => withPlate(a, a.url!)).catch(() => {}));
}

async function withPlate(a: FaceAssets, url: string): Promise<void> {
  const depth = await depthOf(url).catch(() => null);
  if (!depth) return;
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
  // the clean plate is for the pop-out, which only a bordered card has
  u.uHasPlate.value = a.plate && u.uPop.value > 0 ? 1 : 0;
}

/**
 * The finish and the frame are compiled in, so the shader holds only what this look shows (with every finish in it, it
 * took several times the GPU's work to draw any one). Whether that changed the material.
 */
export function setLook(m: THREE.ShaderMaterial, finish: CardFinish, frame: CardFrame): boolean {
  const FOIL = FINISHES[finish].foil, FRAME = frame === 'bordered' ? 0 : frame === 'fullart' ? 2 : 1;
  if (m.defines.FOIL === FOIL && m.defines.FRAME === FRAME) return false;
  Object.assign(m.defines, { FOIL, FRAME });
  m.needsUpdate = true;
  return true;
}

/** Shows a face's assets on a face material, the Card Bling way. */
export function showFace(m: THREE.ShaderMaterial, a: FaceAssets, look: Look): void {
  const prev = m.userData.assets as FaceAssets | undefined;
  if (prev && prev !== a) prev.users.delete(m);
  m.userData.assets = a;
  a.users.add(m);
  const u = m.uniforms;
  setPanel(u, a.panel, a.kind);
  const bordered = look.frame === 'bordered';
  void faceReady(a, look);
  u.uText.value = a.text(look.frame === 'fullart');
  u.uScrim.value = look.frame === 'fullart' ? 0.7 : 0;
  u.uPop.value = bordered ? POP : 0;
  const w = a.panel.windows[0];
  if (w) u.uArtWin.value.set(w.x, w.y, w.w, w.h);
  applyMaps(m, a);
  const f = FINISHES[look.finish];
  setLook(m, look.finish, look.frame);
  // on a bordered card, the whole card or its frame alone (polished gold is always the frame's)
  u.uMask.value = bordered && look.on === 'frame' ? 1 : f.mask;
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
    defines: { FOIL: 0, FRAME: 0 } as Record<string, unknown>,
    uniforms: {
      ...cardUniforms(shared),
      ...frameUniforms(),
      ...FOIL_UNIFORMS(),
      uText: { value: null }, uArt: { value: null }, uDepth: { value: null }, uClean: { value: null }, uCleanDepth: { value: null },
      uHasArt: { value: 0 }, uHasDepth: { value: 0 }, uHasPlate: { value: 0 },
      uImgAspect: { value: 1.37 }, uArtWin: { value: new THREE.Vector4(5, 10.1, 53, 38.9) },
      uArtDepthMM: { value: ART_DEPTH_MM }, uGrow: { value: GROW }, uPom: { value: POM }, uPop: { value: POP }, uThreshold: { value: 0.3 },
      uScrim: { value: 0 },
    },
    vertexShader: CARD_VERT,
    fragmentShader: FRAG,
  });
}

const FRAG = /* glsl */ `
  uniform float uTime;
  uniform sampler2D uText, uArt, uDepth, uClean, uCleanDepth;
  uniform float uHasArt, uHasDepth, uHasPlate, uImgAspect, uArtDepthMM, uGrow, uPom, uPop, uThreshold, uScrim;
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
  vec2 artCoordIn(vec2 mm, vec4 win, float grow, float mag) {
    vec2 w = (mm - (win.xy + win.zw * 0.5)) / win.zw / grow / mag;
    float aspect = win.z / win.w;
    if (aspect > uImgAspect) w.y *= uImgAspect / aspect; else w.x *= aspect / uImgAspect;
    return vec2(w.x + 0.5, 0.5 - w.y);
  }
  vec2 artCoord(vec2 mm, float mag) { return artCoordIn(mm, uArtWin, uGrow, mag); }

  // the art seen through its window: its plane set back behind the frame, and its depth by parallax occlusion; on a
  // borderless card it lies under the whole card, just behind the glass
  vec3 artInWindow(vec2 mm, vec3 V, out float subj) {
    bool under = uBorderless > 0.5;
    vec4 win = under ? vec4(0.0, 0.0, uSize) : uArtWin;
    vec2 c = artCoordIn(mm + vec2(-V.x, V.y) / max(V.z, 0.3) * (under ? 0.1 : uArtDepthMM), win, under ? 1.0 : uGrow, 1.0);
    if (uHasDepth > 0.5 && uPom > 0.0) {
      float aspect = win.z / win.w;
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
        // full art: the picture darkened where the words sit on it, deep under the rules, lighter under the name
        if (uScrim > 0.0) {
          float sy = 1.0 - mm.y / uSize.y;
          float shade = 0.8 * smoothstep(0.64, 0.3, sy) + 0.6 * smoothstep(0.8, 0.95, sy);
          behind *= pow(1.0 - uScrim * clamp(shade, 0.0, 0.85), 2.2);
        }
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
