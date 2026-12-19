import * as THREE from 'three';
import { OVERLAY_LAYER } from './stage';
import type { CardState } from '../protocol';
import { CANVAS_FONT, cardBackTexture, cardFaceTexture, roundRect } from './textures';
import { CardStatus, type StatusContext } from './cardStatus';
import { onSettings, settings, type Settings } from '../settings';
import { faceAssets, faceMaterial, releaseFace, setLook, showFace } from '../rebuilt/face';
import { SLEEVE_FOR_FINISH, sleeveMaterial } from '../rebuilt/sleeve.js';
import { BLING_OWNER, CLOCK } from '../rebuilt/common.js';

/** everything Card Bling decides (a card's faces are made again when it changes) */
const blingKey = (s: Readonly<Settings>) => `${s.cardStyle}|${s.cardFinish}|${s.cardFrame}|${s.cardFinishOn}`;

/** a rebuilt card on the table, unlit (its frame lights itself): about as bright as a printed one in the table's light */
const TABLE_LIT = 0.92;

/** Card size at scale 1 in table units (Arena's creature row of 47 fits ~13 cards at 1.2×). */
export const CARD_W = 2.5;
export const CARD_H = 3.5;
const RADIUS = 0.13;

function cardShape(w: number, h: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

function shapeGeometry(w: number, h: number, r: number): THREE.ShapeGeometry {
  const g = new THREE.ShapeGeometry(cardShape(w, h, r), 6);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    uv[i * 2] = pos.getX(i) / w + 0.5;
    uv[i * 2 + 1] = pos.getY(i) / h + 0.5;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

export const FACE_GEO = shapeGeometry(CARD_W, CARD_H, RADIUS);
export const EDGE_GEO = new THREE.ExtrudeGeometry(cardShape(CARD_W, CARD_H, RADIUS), { depth: 0.01, bevelEnabled: false, curveSegments: 6 });
EDGE_GEO.translate(0, 0, -0.005);
const GLOW_GEO = new THREE.PlaneGeometry(CARD_W * 1.3, CARD_H * 1.21);

/**
 * The "Token" tag on a token's top edge (a token copy of a card is otherwise identical to the real one):
 * a slate pill with a gilt rim, like the interface's chips. One texture for every token, drawn once the
 * typeface has loaded.
 */
const TOKEN_TAG_W = CARD_W * 0.66;
/** the bottom badge's height (P/T, counters, keyword icons) */
const BADGE_H = CARD_W * 0.92 * (96 / 256);
/** the P/T (or loyalty) box at the bottom right of the badge canvas (256×96): a third larger than its first 92×66 */
const PT_BOX = { x: 129, y: 4, w: 123, h: 88, cx: 190.5, baseline: 68, font: 53 };
const TOKEN_TAG_H = TOKEN_TAG_W * (52 / 160);
const TOKEN_TAG_GEO = new THREE.PlaneGeometry(TOKEN_TAG_W, TOKEN_TAG_H);
const MUST_TAG_GEO = new THREE.PlaneGeometry(TOKEN_TAG_W * (220 / 160), TOKEN_TAG_H);
/** the commander's "next cast" tag, under the card */
const CAST_TAG_W = CARD_W;
const CAST_TAG_H = CAST_TAG_W * (104 / 512);
const CAST_TAG_GEO = new THREE.PlaneGeometry(CAST_TAG_W, CAST_TAG_H);

/** a mana symbol's colours on the tag (the HUD's pip colours) */
const PIP_FILL: Record<string, string> = { W: '#fff3c2', U: '#5fb4ff', B: '#a98ad0', R: '#ff6a3d', G: '#5fdc78', C: '#cfc8bc', S: '#dfe9f2' };

/**
 * Draws "Next cast" with the mana symbols it'll take (generic raised by {2} a cast) and, once there's tax, how
 * much of it is tax. A cost like "{3}{W}{U}{B}" (hybrid "{W/U}", Phyrexian "{W/P}", "{X}").
 */
function drawNextCast(c: HTMLCanvasElement, cost: string, casts: number): void {
  const g = c.getContext('2d')!;
  const W = c.width;
  const H = c.height;
  g.clearRect(0, 0, W, H);
  const tax = casts * 2;
  const symbols = [...cost.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
  // the tax goes onto the generic part (added as a generic symbol when the cost has none)
  const generic = symbols.findIndex((x) => /^\d+$/.test(x));
  if (tax > 0) {
    if (generic >= 0) symbols[generic] = String(Number(symbols[generic]) + tax);
    else symbols.unshift(String(tax));
  }
  const taxed = tax > 0 ? (generic >= 0 ? generic : 0) : -1;
  const label = 'Next cast';
  const r = 26;
  const gap = 6;
  g.font = `700 30px ${CANVAS_FONT}`;
  const labelW = g.measureText(label).width;
  const taxText = tax > 0 ? `+${tax} tax` : '';
  g.font = `800 26px ${CANVAS_FONT}`;
  const taxW = taxText ? g.measureText(taxText).width + 14 : 0;
  const pipsW = symbols.length ? symbols.length * (r * 2 + gap) - gap : 0;
  const inner = labelW + 16 + pipsW + (taxW ? 12 + taxW : 0);
  const w = Math.min(W - 6, inner + 40);
  const x0 = (W - w) / 2;
  // the plate: slate and gilt like the Token tag, gold rimmed once taxed
  roundRect(g, x0, 6, w, H - 12, (H - 12) / 2);
  const fill = g.createLinearGradient(0, 6, 0, H - 6);
  fill.addColorStop(0, '#2b3341');
  fill.addColorStop(1, '#10141c');
  g.fillStyle = fill;
  g.fill();
  g.lineWidth = 4;
  g.strokeStyle = tax > 0 ? '#f2c94c' : '#d9b45f';
  g.stroke();
  const scale = Math.min(1, (w - 40) / inner);
  g.save();
  g.translate(x0 + 20, H / 2);
  g.scale(scale, scale);
  let x = 0;
  g.textBaseline = 'middle';
  g.font = `700 30px ${CANVAS_FONT}`;
  g.fillStyle = '#f5dc9a';
  g.fillText(label, x, 2);
  x += labelW + 16;
  symbols.forEach((sym, i) => {
    const cx = x + r;
    const parts = sym.split('/');
    const colours = parts.filter((p) => PIP_FILL[p]).map((p) => PIP_FILL[p]);
    if (colours.length === 2) {
      // hybrid: split diagonally
      g.beginPath();
      g.arc(cx, 0, r, Math.PI * 0.75, Math.PI * 1.75);
      g.fillStyle = colours[0];
      g.fill();
      g.beginPath();
      g.arc(cx, 0, r, Math.PI * 1.75, Math.PI * 2.75);
      g.fillStyle = colours[1];
      g.fill();
    } else {
      g.beginPath();
      g.arc(cx, 0, r, 0, Math.PI * 2);
      g.fillStyle = i === taxed ? '#ffe08a' : colours[0] ?? '#cfc8bc';
      g.fill();
    }
    g.beginPath();
    g.arc(cx, 0, r, 0, Math.PI * 2);
    g.lineWidth = 3;
    g.strokeStyle = i === taxed ? '#b8860b' : 'rgba(0,0,0,0.6)';
    g.stroke();
    // a number, X, or a Phyrexian / colourless mark; coloured symbols need no letter
    const text = /^\d+$/.test(sym) || sym === 'X' ? sym : parts.includes('P') ? 'Φ' : sym === 'C' ? 'C' : sym === 'S' ? '❄' : '';
    if (text) {
      g.font = `800 ${text.length > 1 ? 26 : 32}px ${CANVAS_FONT}`;
      g.fillStyle = '#15110c';
      g.textAlign = 'center';
      g.fillText(text, cx, 2);
      g.textAlign = 'left';
    }
    x += r * 2 + gap;
  });
  if (taxText) {
    x += 12;
    g.font = `800 26px ${CANVAS_FONT}`;
    g.fillStyle = '#ffe08a';
    g.fillText(taxText, x, 2);
  }
  g.restore();
}
/**
 * The Speed card (Aetherdrift's "Start Your Engines!", TDFT 14) prints a track of 1, 2, 3 down its middle:
 * each circle's centre in card units (from the card's centre, y up) and its radius, measured off the printing.
 */
const SPEED_TRACK = { x: 0, y: [1.297, 0.762, 0.242], r: 0.225 };

let speedMarkTex: THREE.CanvasTexture | null = null;
/** A white-hot ring with a red-orange glow, clear in the middle so the number shows through. */
function speedMarkTexture(): THREE.CanvasTexture {
  if (speedMarkTex) return speedMarkTex;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  const mid = 128;
  // the glow, brightest at the ring (radius 92) and fading both ways
  const glow = g.createRadialGradient(mid, mid, 60, mid, mid, 127);
  glow.addColorStop(0, 'rgba(255, 90, 30, 0)');
  glow.addColorStop(0.48, 'rgba(255, 110, 30, 0.95)');
  glow.addColorStop(0.62, 'rgba(255, 80, 20, 0.6)');
  glow.addColorStop(1, 'rgba(255, 60, 10, 0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, 256, 256);
  for (const [w, col] of [[22, '#ffb347'], [9, '#ffffff']] as const) {
    g.lineWidth = w;
    g.strokeStyle = col;
    g.beginPath();
    g.arc(mid, mid, 92, 0, Math.PI * 2);
    g.stroke();
  }
  speedMarkTex = new THREE.CanvasTexture(c);
  speedMarkTex.colorSpace = THREE.SRGBColorSpace;
  return speedMarkTex;
}

let speedDimTex: THREE.CanvasTexture | null = null;
/** A soft dark disc that veils a number on the track that isn't the current speed. */
function speedDimTexture(): THREE.CanvasTexture {
  if (speedDimTex) return speedDimTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const veil = g.createRadialGradient(64, 64, 40, 64, 64, 63);
  veil.addColorStop(0, 'rgba(6, 6, 12, 0.62)');
  veil.addColorStop(0.75, 'rgba(6, 6, 12, 0.5)');
  veil.addColorStop(1, 'rgba(6, 6, 12, 0)');
  g.fillStyle = veil;
  g.fillRect(0, 0, 128, 128);
  speedDimTex = new THREE.CanvasTexture(c);
  speedDimTex.colorSpace = THREE.SRGBColorSpace;
  return speedDimTex;
}

/** The tags' colours: "Token" in slate and gilt, "Must attack" (while attackers are declared) in red. */
const TAGS = {
  Token: { w: 160, top: '#2b3341', bottom: '#10141c', rim: '#d9b45f', ink: '#f5dc9a' },
  'Must attack': { w: 220, top: '#b3321f', bottom: '#6a150d', rim: '#ffb59a', ink: '#fff3e6' },
};
const tagTex: Partial<Record<keyof typeof TAGS, THREE.CanvasTexture>> = {};
function tagTexture(label: keyof typeof TAGS): THREE.CanvasTexture {
  const made = tagTex[label];
  if (made) return made;
  const { w, top, bottom, rim, ink } = TAGS[label];
  const c = document.createElement('canvas');
  c.width = w;
  c.height = 52;
  const tex = (tagTex[label] = new THREE.CanvasTexture(c));
  tex.colorSpace = THREE.SRGBColorSpace;
  const draw = () => {
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, w, 52);
    roundRect(g, 3, 3, w - 6, 46, 23);
    const fill = g.createLinearGradient(0, 3, 0, 49);
    fill.addColorStop(0, top);
    fill.addColorStop(1, bottom);
    g.fillStyle = fill;
    g.fill();
    g.lineWidth = 3.5;
    g.strokeStyle = rim;
    g.stroke();
    g.fillStyle = ink;
    g.font = `700 29px ${CANVAS_FONT}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(label, w / 2, 28);
    tex.needsUpdate = true;
  };
  draw();
  if (document.fonts) void document.fonts.load(`700 29px Alegreya`).then(draw, () => {});
  return tex;
}

let glowTex: THREE.Texture | null = null;
function glowTexture(): THREE.Texture {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 340;
  const g = c.getContext('2d')!;
  g.filter = 'blur(7px)';
  g.strokeStyle = '#fff';
  g.lineWidth = 12;
  roundRect(g, 30, 30, 196, 280, 14);
  g.stroke();
  glowTex = new THREE.CanvasTexture(c);
  return glowTex;
}

export type Highlight = 'none' | 'playable' | 'autoPay' | 'selectable' | 'chosen' | 'attacking' | 'blocking' | 'target';

/**
 * The design's frame language: playable green, picks in arcane blue (brighter once picked), attackers
 * red ("aggressive"), blockers silver-blue, targets fiery orange, the auto-pay plan violet ("passive").
 */
const HIGHLIGHT_COLORS: Record<Highlight, THREE.Color> = {
  none: new THREE.Color(0, 0, 0),
  playable: new THREE.Color('#4fe07a').multiplyScalar(1.5),
  autoPay: new THREE.Color('#a565ff').multiplyScalar(1.7),
  selectable: new THREE.Color('#4c9dff').multiplyScalar(1.6),
  chosen: new THREE.Color('#9fd8ff').multiplyScalar(1.9),
  attacking: new THREE.Color('#ff4a32').multiplyScalar(1.6),
  blocking: new THREE.Color('#b9c8ff').multiplyScalar(1.6),
  target: new THREE.Color('#ff7a26').multiplyScalar(1.9),
};

/** Plain hover (nothing to do with the card) is a soft neutral rim, so green always means playable. */
const HOVER_COLOR = new THREE.Color('#fff4dc').multiplyScalar(0.7);

/** Shared GLSL that eats the card away along noise with a glowing rim (death, exile). */
function addDissolve(mat: THREE.MeshStandardMaterial, uniforms: { uDissolve: { value: number }; uEdge: { value: THREE.Color }; uPhase: { value: number } }): void {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uDissolve = uniforms.uDissolve;
    shader.uniforms.uEdge = uniforms.uEdge;
    shader.uniforms.uPhase = uniforms.uPhase;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vDUv;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvDUv = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
         uniform float uDissolve; uniform vec3 uEdge; uniform float uPhase; varying vec2 vDUv;
         float dHash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
         float dNoise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
           return mix(mix(dHash(i), dHash(i+vec2(1,0)), u.x), mix(dHash(i+vec2(0,1)), dHash(i+vec2(1,1)), u.x), u.y); }`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
         #ifdef DISSOLVE
         float dn = dNoise(vDUv * 7.0) * 0.6 + dNoise(vDUv * 23.0) * 0.4;
         float edge = dn - uDissolve * 1.15;
         if (uDissolve > 0.0 && edge < 0.0) discard;
         totalEmissiveRadiance += uEdge * smoothstep(0.08, 0.0, edge) * step(0.001, uDissolve) * 4.0;
         #endif`,
      )
      // phased out: 70% desaturated, at 30% opacity
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
         float pg = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));
         gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(pg), 0.7 * uPhase);
         gl_FragColor.a *= mix(1.0, 0.3, uPhase);`,
      );
  };
}

/**
 * A foil card's sheen: a thin additive layer over the face. Rainbow foil shifts hue across the card and with the
 * angle it's seen at, a bright band sweeping slowly over it; etched foil is a fainter silver-gold shimmer with a
 * fine grain, as the real finish is.
 */
export function foilMaterial(etched: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: Math.random() * 20 }, uStrength: { value: 1 }, uEtched: { value: etched ? 1 : 0 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    vertexShader: `
      varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform float uTime; uniform float uStrength; uniform float uEtched;
      varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      vec3 hsv(float h, float s, float v) { vec3 k = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0); return v * mix(vec3(1.0), k, s); }
      float grain(vec2 p) { return fract(sin(dot(floor(p), vec2(12.9898, 78.233))) * 43758.5453); }
      void main() {
        // how the card faces the eye: tilting it (or the camera moving) rolls the colours
        float facing = dot(normalize(vN), normalize(vV));
        float tilt = vN.x * 0.9 + vN.y * 0.6;
        float diag = vUv.x * 0.7 + vUv.y * 1.1;
        float band = pow(0.5 + 0.5 * sin(diag * 5.0 - uTime * 0.7 + tilt * 6.0), 3.0);
        vec3 col;
        if (uEtched > 0.5) {
          vec3 metal = mix(vec3(1.0, 0.86, 0.6), vec3(0.78, 0.86, 1.0), 0.5 + 0.5 * sin(diag * 3.0 + tilt * 4.0 + uTime * 0.2));
          float g = grain(vUv * vec2(260.0, 360.0));
          col = metal * (0.06 + 0.24 * band) * (0.7 + 0.6 * g);
        } else {
          float hue = fract(diag * 0.55 + tilt * 0.8 + (1.0 - facing) * 1.4 + uTime * 0.03);
          col = hsv(hue, 0.7, 1.0) * (0.05 + 0.22 * band);
        }
        gl_FragColor = vec4(col * uStrength, 1.0);
      }`,
  });
}

/**
 * The dissolve is compiled into a card's material only while it dissolves: a shader that can discard loses the GPU's
 * hidden-surface removal, so every card in a pile was shaded in full under the ones over it.
 */
function setDissolving(mat: THREE.Material, on: boolean): void {
  const defines = (mat.defines ??= {});
  if ('DISSOLVE' in defines === on) return;
  if (on) defines.DISSOLVE = '';
  else delete defines.DISSOLVE;
  mat.needsUpdate = true;
}

/**
 * The dissolving versions of the cards' shaders, compiled ahead (and kept, by holding a material of each) so the first
 * card to die doesn't stall the game while its shader is made: each drawn once, too small to see, on the table and in
 * the hand's pass.
 */
export function warmDissolves(scene: THREE.Scene): void {
  const shared = { uDissolve: { value: 0 }, uEdge: { value: new THREE.Color() }, uPhase: { value: 0 } };
  const draw = (mat: THREE.Material, onTable: boolean): THREE.Mesh => {
    mat.toneMapped = onTable;
    setDissolving(mat, true);
    const m = new THREE.Mesh(FACE_GEO, mat);
    m.scale.setScalar(1e-6);
    m.frustumCulled = false;
    m.layers.set(onTable ? 0 : OVERLAY_LAYER);
    m.onAfterRender = () => { m.visible = false; };
    scene.add(m);
    return m;
  };
  const faces: THREE.Mesh[] = [];
  for (const onTable of [true, false]) {
    const printed = new THREE.MeshStandardMaterial({ map: cardBackTexture(), emissiveMap: cardBackTexture(), emissive: 0xffffff });
    addDissolve(printed, shared);
    draw(printed, onTable);
  }
  // the 3D face in Card Bling's look (again when the look changes)
  onSettings((st) => {
    if (st.cardStyle !== '3d') return;
    if (!faces.length) for (const onTable of [true, false]) faces.push(draw(faceMaterial(shared), onTable));
    for (const m of faces) if (setLook(m.material as THREE.ShaderMaterial, st.cardFinish, st.cardFrame)) m.visible = true;
  });
}

export class CardObject {
  readonly root = new THREE.Group();
  /** Local wobble/lift layer so animations don't fight the layout transform on root. */
  readonly body = new THREE.Group();
  /** Idle hover for flyers, under body so it never fights the strike and wobble tweens. */
  private readonly lift = new THREE.Group();
  /** a hovered hand card turns a little toward the pointer (setTilt); between body and lift */
  private readonly tilter = new THREE.Group();
  private readonly tiltTarget = new THREE.Vector2();
  private hoverH = 0;
  /** a flyer brought down to the table (the enclave's vines dragging it under): it stops floating, quickly */
  grounded = false;
  onTable = false;
  /** dropped from the table and its materials freed: an animation still running on it must not put it back */
  disposed = false;
  readonly id: number;
  state: CardState;
  highlight: Highlight = 'none';
  hovered = false;

  private readonly front: THREE.Mesh;
  private readonly back: THREE.Mesh;
  private readonly edge: THREE.Mesh;
  private readonly glow: THREE.Mesh;
  private readonly frontMat: THREE.MeshStandardMaterial;
  private readonly backMat: THREE.MeshStandardMaterial;
  private readonly glowMat: THREE.MeshBasicMaterial;
  private readonly badge: THREE.Mesh;
  private readonly tokenTag: THREE.Mesh;
  /** made the first time this card must attack */
  private mustTag: THREE.Mesh | null = null;
  /** a commander in the command zone: what casting it next will cost, tax included (made when first needed) */
  private castTag: THREE.Mesh | null = null;
  private castTagKey = '';
  /** on the Speed card: the ring around the current number on its track */
  private readonly speedMark: THREE.Mesh;
  /** and veils over the other numbers, so the current one stands out */
  private readonly speedDims: THREE.Mesh[];
  private readonly badgeCanvas = document.createElement('canvas');
  private readonly badgeTex: THREE.CanvasTexture;
  private readonly dissolve = { uDissolve: { value: 0 }, uEdge: { value: new THREE.Color('#ff7a2a') }, uPhase: { value: 0 } };
  /** goad, frost, shields, phasing and the rest (see cardStatus) */
  private readonly status = new CardStatus();
  /** who's who at the table, for the status labels (set by the table) */
  statusContext: StatusContext = { playerName: (id) => `P${id + 1}`, goadAway: () => null };
  /** an attachment showing above its host: the badge (counters, P/T) moves up into the strip that shows */
  private badgeTop = false;
  /** an attachment of a flyer floats with it (set by the table), rather than lying hidden under it */
  floatWith: CardObject | null = null;
  private phase = 0;
  private faceKey = '';
  /** the foil sheen over the face, made the first time the card shows as foil */
  private foil: THREE.Mesh | null = null;
  private badgeKey = '';
  private glowStrength = 0;
  private time = Math.random() * 10;
  private hurtT = 0;
  /** Card Bling's 3D card: the rebuilt face (rebuilt/face.ts), and the sleeve on the back and on a face-down front */
  private rebuilt: THREE.ShaderMaterial | null = null;
  private sleeveFront: THREE.ShaderMaterial | null = null;
  private sleeveBack: THREE.ShaderMaterial | null = null;
  private styleKey = blingKey(settings);
  private readonly unsubSettings: () => void;

  constructor(state: CardState) {
    this.id = state.id;
    this.state = state;

    this.frontMat = new THREE.MeshStandardMaterial({ map: cardBackTexture(), emissiveMap: cardBackTexture(), emissive: 0xffffff, roughness: 0.6, metalness: 0 });
    this.backMat = new THREE.MeshStandardMaterial({ map: cardBackTexture(), emissiveMap: cardBackTexture(), emissive: 0xffffff, roughness: 0.6, metalness: 0 });
    addDissolve(this.frontMat, this.dissolve);
    addDissolve(this.backMat, this.dissolve);

    this.front = new THREE.Mesh(FACE_GEO, this.frontMat);
    this.front.position.z = 0.011;
    this.back = new THREE.Mesh(FACE_GEO, this.backMat);
    this.back.rotation.y = Math.PI;
    this.back.position.z = -0.011;
    this.edge = new THREE.Mesh(EDGE_GEO, new THREE.MeshStandardMaterial({ color: '#0d0d10', roughness: 0.8 }));
    for (const m of [this.front, this.back, this.edge]) m.userData.cardId = state.id;
    this.castShadows();

    this.glowMat = new THREE.MeshBasicMaterial({
      map: glowTexture(),
      color: 0x000000,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.glow = new THREE.Mesh(GLOW_GEO, this.glowMat);
    this.glow.position.z = -0.02;
    this.glow.renderOrder = -1;

    this.badgeCanvas.width = 256;
    this.badgeCanvas.height = 96;
    this.badgeTex = new THREE.CanvasTexture(this.badgeCanvas);
    this.badgeTex.colorSpace = THREE.SRGBColorSpace;
    this.badge = new THREE.Mesh(
      new THREE.PlaneGeometry(CARD_W * 0.92, BADGE_H),
      new THREE.MeshBasicMaterial({ map: this.badgeTex, transparent: true, depthWrite: false }),
    );
    // above the status overlays and labels (cardStatus), so P/T and counters always read
    this.badge.position.set(0, -CARD_H / 2 + 0.25, 0.05);
    this.badge.visible = false;

    // straddles the top edge, above the name bar rather than over it
    this.tokenTag = new THREE.Mesh(TOKEN_TAG_GEO, new THREE.MeshBasicMaterial({ map: tagTexture('Token'), transparent: true, depthWrite: false }));
    this.tokenTag.position.set(0, CARD_H / 2 + TOKEN_TAG_H * 0.18, 0.025);
    this.tokenTag.visible = false;

    // the ring sits clear outside the printed circle's own gilt rim (92/128 of its half width is the ring)
    const ring = (SPEED_TRACK.r * 1.28 * 128) / 92;
    this.speedMark = new THREE.Mesh(
      new THREE.PlaneGeometry(ring * 2, ring * 2),
      new THREE.MeshBasicMaterial({ map: speedMarkTexture(), transparent: true, depthWrite: false, toneMapped: false }),
    );
    this.speedMark.visible = false;
    const dimGeo = new THREE.PlaneGeometry(SPEED_TRACK.r * 2.3, SPEED_TRACK.r * 2.3);
    this.speedDims = SPEED_TRACK.y.map((y) => {
      const m = new THREE.Mesh(dimGeo, new THREE.MeshBasicMaterial({ map: speedDimTexture(), transparent: true, depthWrite: false, toneMapped: false }));
      m.position.set(SPEED_TRACK.x, y, 0.05);
      m.visible = false;
      return m;
    });

    this.lift.add(this.glow, this.edge, this.front, this.back, this.badge, this.tokenTag, this.speedMark, ...this.speedDims, this.status.group);
    this.tilter.add(this.lift);
    this.body.add(this.tilter);
    this.root.add(this.body);
    this.root.rotation.order = 'YXZ';
    this.root.userData.cardId = state.id;
    this.update(state);
    // Card Bling changed: the faces and sleeves again
    this.unsubSettings = onSettings((st) => {
      const k = blingKey(st);
      if (k === this.styleKey) return;
      this.styleKey = k;
      this.faceKey = '';
      this.update(this.state);
    });
  }

  /** the 3D materials this card has made (each follows the card's space, phase and tint) */
  private blingMats(): THREE.ShaderMaterial[] {
    return [this.rebuilt, this.sleeveFront, this.sleeveBack].filter((m): m is THREE.ShaderMaterial => !!m);
  }

  /** a 3D material set for where the card is: lit and tone mapped on the table, true colours in the hand */
  private dress(m: THREE.ShaderMaterial): THREE.ShaderMaterial {
    m.uniforms.uLit.value = this.onTable ? TABLE_LIT : 1;
    if (m === this.rebuilt) setDissolving(m, this.dissolve.uDissolve.value > 0);
    const see = this.phase > 0;
    if (m.toneMapped !== this.onTable || m.transparent !== see) {
      m.toneMapped = this.onTable;
      m.transparent = see;
      m.needsUpdate = true;
    }
    return m;
  }

  /** the sleeve for Card Bling's finish, on the back or on a face-down front */
  private sleeve(which: 'front' | 'back'): THREE.ShaderMaterial {
    const kind = SLEEVE_FOR_FINISH[settings.cardFinish];
    let m = which === 'front' ? this.sleeveFront : this.sleeveBack;
    if (!m) {
      m = sleeveMaterial(this.dissolve, kind) as THREE.ShaderMaterial;
      if (which === 'front') this.sleeveFront = m; else this.sleeveBack = m;
    }
    m.uniforms.uKind.value = kind;
    return this.dress(m);
  }

  update(state: CardState): void {
    this.state = state;
    // face down shows the back, except a card you may look at sitting in exile (Gonti's, an impulse draw): it's in
    // your band of cards to cast, so you see what it is
    const shown = state.visible && (!state.faceDown || (state.peek && state.zone === 'Exile'));
    // Card Bling is for your own cards: everyone else's (the computer's decks among them) stay printed
    const bling = settings.cardStyle === '3d' && state.owner != null && state.owner === BLING_OWNER.id;
    const key = (shown ? `${state.name}|${state.set}|${state.cn}|${state.state}` : 'back') + (bling ? '|3d' : '');
    this.back.material = bling ? this.sleeve('back') : this.backMat;
    if (key !== this.faceKey) {
      this.faceKey = key;
      if (!shown) {
        this.frontMat.map = cardBackTexture();
        this.frontMat.emissiveMap = cardBackTexture();
        this.frontMat.needsUpdate = true;
        this.front.material = bling ? this.sleeve('front') : this.frontMat;
      } else {
        const want = key;
        // the printed face (shown until a rebuilt one is ready, and kept for the ward crystal to refract)
        cardFaceTexture(state).then((tex) => {
          if (this.faceKey !== want) return;
          this.frontMat.map = tex;
          this.frontMat.emissiveMap = tex;
          this.frontMat.needsUpdate = true;
        });
        this.front.material = this.frontMat;
        if (bling) {
          const look = { finish: settings.cardFinish, on: settings.cardFinishOn, frame: settings.cardFrame };
          faceAssets(state).then((a) => {
            if (!a || this.disposed || this.faceKey !== want || settings.cardStyle !== '3d') return;
            this.rebuilt ??= faceMaterial(this.dissolve);
            showFace(this.rebuilt, a, look);
            this.front.material = this.dress(this.rebuilt);
          });
        } else if (this.rebuilt) {
          releaseFace(this.rebuilt);
        }
      }
    }
    this.drawBadge();
    this.tokenTag.visible = !!state.token && state.zone === 'Battlefield' && state.visible;
    // (a 3D card's finish is Card Bling's, not the printing's foil)
    this.showFoil(shown && !bling ? state.foil : undefined);
    this.status.sync(state, this.onTable, this.statusContext);
    this.showNextCast();
  }

  /**
   * A commander back in the command zone after being cast wears a tag under its bottom edge with what it costs to
   * cast next: its mana cost with {2} more generic for each time it's been cast from there (commander tax), the
   * tax spelled out. Before its first cast there's no tax, so no tag.
   */
  private showNextCast(): void {
    const s = this.state;
    const casts = s.commanderCasts ?? 0;
    const show = !!s.commander && s.zone === 'Command' && s.visible && casts > 0;
    const key = show ? `${s.manaCost ?? ''}|${casts}` : '';
    if (key === this.castTagKey) return;
    this.castTagKey = key;
    if (!show) {
      if (this.castTag) this.castTag.visible = false;
      return;
    }
    if (!this.castTag) {
      const c = document.createElement('canvas');
      c.width = 512;
      c.height = 104;
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      this.castTag = new THREE.Mesh(CAST_TAG_GEO, new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false }));
      this.castTag.position.set(0, -CARD_H / 2 - CAST_TAG_H * 0.62, 0.055);
      this.castTag.layers.mask = this.tokenTag.layers.mask;
      this.lift.add(this.castTag);
    }
    this.castTag.visible = true;
    const mat = this.castTag.material as THREE.MeshBasicMaterial;
    drawNextCast((mat.map as THREE.CanvasTexture).image as HTMLCanvasElement, s.manaCost ?? '', casts);
    (mat.map as THREE.CanvasTexture).needsUpdate = true;
  }

  /** Re-reads the status labels' context (a player's name, where the goader sits) without a new state. */
  refreshStatus(): void {
    this.status.sync(this.state, this.onTable, this.statusContext);
  }

  /** whether a shield counter's bubble is up */
  get shielded(): boolean {
    return this.status.shielded;
  }

  /** An attachment peeking out above its host shows its badge in that strip, under its name bar. */
  setBadgeTop(on: boolean): void {
    if (on === this.badgeTop) return;
    this.badgeTop = on;
    this.badge.position.y = on ? CARD_H / 2 - 0.42 - BADGE_H / 2 : -CARD_H / 2 + 0.25;
  }

  private showFoil(kind: 'foil' | 'etched' | undefined): void {
    if (!kind) {
      if (this.foil) this.foil.visible = false;
      return;
    }
    const etched = kind === 'etched';
    if (!this.foil || (this.foil.material as THREE.ShaderMaterial).uniforms.uEtched.value !== (etched ? 1 : 0)) {
      if (this.foil) {
        this.foil.removeFromParent();
        (this.foil.material as THREE.Material).dispose();
      }
      this.foil = new THREE.Mesh(FACE_GEO, foilMaterial(etched));
      this.foil.position.z = 0.0115;
      this.foil.renderOrder = 1;
      this.foil.layers.set(this.onTable ? 0 : OVERLAY_LAYER);
      this.lift.add(this.foil);
    }
    this.foil.visible = true;
  }

  /**
   * A hovered hand card turns toward the pointer: u, v are where it points on the card, -0.5..0.5 from its middle
   * (the side under the pointer dips away, as if pressed). It eases back flat once it isn't hovered.
   */
  setTilt(u: number, v: number): void {
    this.tiltTarget.set(u, v);
  }

  /** Marks a creature that must attack this combat (across its art, clear of the Token tag and its name). */
  setMustAttack(on: boolean): void {
    if (!this.mustTag) {
      if (!on) return;
      this.mustTag = new THREE.Mesh(MUST_TAG_GEO, new THREE.MeshBasicMaterial({ map: tagTexture('Must attack'), transparent: true, depthWrite: false }));
      this.mustTag.position.set(0, CARD_H * 0.3, 0.026);
      this.mustTag.layers.mask = this.tokenTag.layers.mask;
      this.lift.add(this.mustTag);
    }
    this.mustTag.visible = on;
  }

  /** P/T, loyalty, damage and counters, drawn along the bottom of battlefield cards. */
  private drawBadge(): void {
    const s = this.state;
    // a face-down permanent still shows its public P/T (a 2/2) and counters
    const faceDownPT = s.zone === 'Battlefield' && (s.faceDown || !s.visible) ? s.faceDownPT : undefined;
    const onField = s.zone === 'Battlefield' && (s.visible || !!faceDownPT);
    const counters = Object.entries(s.counters ?? {}).filter(([, n]) => n > 0);
    const showPT = !!faceDownPT || (s.creature && s.power !== undefined);
    const pt = faceDownPT ?? (showPT ? `${s.power}/${(s.toughness ?? 0) - (s.damage ?? 0)}` : '');
    // which way each stat moved from its base: counters, anthems, pumps, -X/-X effects
    const dp = !faceDownPT && showPT && s.basePower !== undefined ? s.power! - s.basePower : 0;
    const dt = !faceDownPT && showPT && s.baseToughness !== undefined ? (s.toughness ?? 0) - s.baseToughness : 0;
    const loyalty = s.planeswalker && !faceDownPT ? String(s.loyalty ?? '') : '';
    // counters sorted into what each looks like: +1/+1 and -1/-1 netted into one pill, keyword counters as ringed
    // icons, stun as an ice-lock pill, shields as the bubble round the card (a pill only when there are several)
    let netP = 0;
    let netT = 0;
    let stun = 0;
    const keywordCounters = new Set<string>();
    const others: [string, number][] = [];
    for (const [k, n] of counters) {
      const v = ptCounter(k);
      if (v) {
        netP += v[0] * n;
        netT += v[1] * n;
      } else if (k.toLowerCase() === 'stun') stun += n;
      else if (k.toLowerCase() === 'shield') {
        if (n > 1) others.push([k, n]);
      } else if (KEYWORD_ICONS[k] || k === 'Flying') keywordCounters.add(k);
      else others.push([k, n]);
    }
    const icons = onField && !faceDownPT ? keywordIcons(s, keywordCounters) : [];
    const key = `${onField}|${pt}|${dp},${dt}|${loyalty}|${s.damage}|${counters.map(([k, n]) => k + n).join(',')}|${icons.map((i) => i.glyph + (i.ring ? 'o' : '')).join('')}`;
    if (key === this.badgeKey) return;
    this.badgeKey = key;
    const anyCounters = netP !== 0 || netT !== 0 || stun > 0 || others.length > 0;
    this.badge.visible = onField && (pt !== '' || loyalty !== '' || anyCounters || icons.length > 0);
    if (!this.badge.visible) return;

    const g = this.badgeCanvas.getContext('2d')!;
    g.clearRect(0, 0, 256, 96);
    // keyword icons sit just left of the P/T box, newest-relevant first (a ring round those from counters); with
    // counter pills too, the icons go in a smaller row above them and the pills get the whole width
    const twoRows = icons.length > 0 && anyCounters;
    const r = twoRows ? 13 : 17;
    const iconY = twoRows ? 14 : 51;
    let left = 125;
    let iconX = 4;
    for (const icon of icons.slice(0, twoRows ? 3 : 4)) {
      let cx: number;
      if (twoRows) {
        cx = iconX + r;
        iconX += r * 2 + 6;
      } else {
        left -= 38;
        cx = left + 17;
      }
      g.beginPath();
      g.arc(cx, iconY, r, 0, Math.PI * 2);
      g.fillStyle = icon.bg;
      g.fill();
      g.lineWidth = 3;
      g.strokeStyle = 'rgba(0,0,0,0.55)';
      g.stroke();
      if (icon.ring) {
        g.beginPath();
        g.arc(cx, iconY, r + 3, 0, Math.PI * 2);
        g.lineWidth = 3;
        g.strokeStyle = '#fff4c8';
        g.stroke();
      }
      g.fillStyle = icon.fg;
      const fs = (icon.glyph.length > 2 ? 12 : icon.glyph.length > 1 ? 15 : 21) * (r / 17);
      g.font = `800 ${fs}px ${CANVAS_FONT}`;
      g.textAlign = 'center';
      g.fillText(icon.glyph, cx, iconY + fs * 0.33);
      g.textAlign = 'left';
    }
    // pills, left to right, in what room the icons leave
    let x = 4;
    const pillY = twoRows ? 33 : 30;
    const pillH = twoRows ? 47 : 50;
    const pillAt = (label: string, bg: string, fg: string) => {
      const room = left - 6 - x;
      if (room < 30) return;
      g.font = `700 26px ${CANVAS_FONT}`;
      const w = Math.min(room, g.measureText(label).width + 22);
      g.fillStyle = bg;
      roundRect(g, x, pillY, w, pillH, 14);
      g.fill();
      g.fillStyle = fg;
      g.fillText(label, x + 11, pillY + pillH / 2 + 9, w - 22);
      x += w + 5;
    };
    if (netP !== 0 || netT !== 0) {
      const sign = (n: number) => (n < 0 ? `−${-n}` : `+${n}`);
      const up = netP + netT > 0;
      // saturated: the table's lighting greys out dark tints
      pillAt(`${sign(netP)}/${sign(netT)}`, up ? '#1e9a46' : '#c42a1e', '#ffffff');
    }
    if (stun > 0) pillAt(`🔒 Stun${stun > 1 ? ` ×${stun}` : ''}`, '#7fc4f0', '#06233a');
    if (others.length) {
      pillAt(others.map(([k, n]) => (n > 1 ? `${prettyCounter(k)} ×${n}` : prettyCounter(k))).join('  '), 'rgba(20,16,30,0.86)', '#e8dcff');
    }
    if (pt) {
      const damaged = (s.damage ?? 0) > 0;
      const shade = (d: number, hurt = false) => (hurt || d < 0 ? '#c0281c' : d > 0 ? '#16803a' : '#15110c');
      const up = dp > 0 || dt > 0;
      const down = dp < 0 || dt < 0 || damaged;
      g.fillStyle = up && !down ? 'rgba(228,248,232,0.97)' : down && !up ? 'rgba(252,232,228,0.97)' : 'rgba(245,238,220,0.96)';
      roundRect(g, PT_BOX.x, PT_BOX.y, PT_BOX.w, PT_BOX.h, 20);
      g.fill();
      g.strokeStyle = up && !down ? '#1f9a48' : down && !up ? '#c0281c' : '#2a2117';
      g.lineWidth = up !== down ? 6 : 4;
      g.stroke();
      // power and toughness coloured separately: a +2/-1 shows green over red
      const [pw, tg] = pt.split('/');
      g.font = `800 ${PT_BOX.font}px ${CANVAS_FONT}`;
      const sw = g.measureText('/').width;
      const pwW = g.measureText(pw).width;
      const total = pwW + sw + g.measureText(tg).width;
      const scale = Math.min(1, (PT_BOX.w - 16) / total);
      g.save();
      g.translate(PT_BOX.cx - (total * scale) / 2, PT_BOX.baseline);
      g.scale(scale, 1);
      g.fillStyle = shade(dp);
      g.fillText(pw, 0, 0);
      g.fillStyle = '#15110c';
      g.fillText('/', pwW, 0);
      g.fillStyle = shade(dt, damaged);
      g.fillText(tg, pwW + sw, 0);
      g.restore();
    } else if (loyalty) {
      g.fillStyle = 'rgba(30,24,16,0.92)';
      roundRect(g, PT_BOX.x, PT_BOX.y, PT_BOX.w, PT_BOX.h, 20);
      g.fill();
      g.strokeStyle = '#d6b25e';
      g.lineWidth = 4;
      g.stroke();
      g.fillStyle = '#f2e3b8';
      g.font = `800 ${PT_BOX.font}px ${CANVAS_FONT}`;
      g.textAlign = 'center';
      g.fillText(loyalty, PT_BOX.cx, PT_BOX.baseline, PT_BOX.w - 12);
      g.textAlign = 'left';
    }
    this.badgeTex.needsUpdate = true;
  }

  /**
   * Table cards take the scene's light and shadow; hand and stack cards (screen space) show the
   * printed card at its true colours, untouched by lighting or tone mapping.
   */
  setSpace(onTable: boolean): void {
    const was = this.onTable;
    this.onTable = onTable;
    if (was !== onTable) this.status.sync(this.state, onTable, this.statusContext);
    this.castShadows();
    // screen-space cards draw in the overlay pass, after bloom/tone mapping, so their art keeps its true colour
    for (const m of [this.front, this.back, this.edge, this.badge, this.tokenTag, ...(this.mustTag ? [this.mustTag] : []), ...(this.castTag ? [this.castTag] : []), ...(this.foil ? [this.foil] : []), this.speedMark, ...this.speedDims]) m.layers.set(onTable ? 0 : OVERLAY_LAYER);
    for (const m of this.blingMats()) this.dress(m);
    for (const mat of [this.frontMat, this.backMat]) {
      mat.color.setScalar(onTable ? 0.62 : 0);
      mat.emissiveIntensity = onTable ? 0.42 : 1;
      if (mat.toneMapped === onTable) continue;
      mat.toneMapped = onTable;
      mat.needsUpdate = true;
    }
  }

  /** The card's body casts its shadow; the faces, the same shape, only while the body is hidden (phased out). */
  private castShadows(): void {
    this.edge.castShadow = this.onTable;
    this.front.castShadow = this.back.castShadow = this.onTable && !this.edge.visible;
  }

  /** Shown greyed out: looked at but not usable right now (a stashed card on someone else's turn). */
  setDim(on: boolean): void {
    this.dim = on;
  }
  private dim = false;
  private shade = 1;

  setHighlight(h: Highlight): void {
    this.highlight = h;
  }

  /** 0 → intact, 1 → gone. */
  setDissolve(v: number, edge?: THREE.ColorRepresentation): void {
    this.dissolve.uDissolve.value = v;
    for (const m of [this.frontMat, this.backMat, this.rebuilt]) if (m) setDissolving(m, v > 0);
    if (edge) this.dissolve.uEdge.value.set(edge);
    this.badge.visible = v === 0 && this.badge.visible;
  }

  /** Flush the card red for a moment (it was just dealt damage). */
  hurt(): void {
    this.hurtT = 1;
  }

  /**
   * On the Speed card: ring the current speed on its track (1 to 3; at 4 the card has turned to Max Speed,
   * which needs no mark). Null or anything else hides it.
   */
  setSpeedMark(speed: number | null): void {
    const show = speed != null && speed >= 1 && speed <= 3 && this.state.state !== 'Backside';
    this.speedMark.visible = show;
    // well off the face: a hair's gap loses the depth test to the face itself at this distance
    if (show) this.speedMark.position.set(SPEED_TRACK.x, SPEED_TRACK.y[speed - 1], 0.06);
    this.speedDims.forEach((m, i) => (m.visible = show && i !== speed! - 1));
  }

  tick(dt: number): void {
    this.time += dt;
    this.status.setFlash(this.hovered || this.highlight === 'target');
    if (this.state.goadedBy?.length) this.status.aimGoad(this.statusContext);
    this.status.setFace(this.frontMat.map);
    this.status.tick(dt);
    // phased out: faded, greyed and lifted a little off the mat (eased in and out)
    const phaseTarget = this.state.phasedOut && this.state.zone === 'Battlefield' ? 1 : 0;
    if (this.phase !== phaseTarget) {
      this.phase += (phaseTarget - this.phase) * Math.min(1, dt * 5);
      if (Math.abs(this.phase - phaseTarget) < 0.01) this.phase = phaseTarget;
      this.dissolve.uPhase.value = this.phase;
      const see = this.phase > 0;
      for (const mat of [this.frontMat, this.backMat]) {
        if (mat.transparent !== see) {
          mat.transparent = see;
          mat.needsUpdate = true;
        }
      }
      for (const m of this.blingMats()) this.dress(m);
      this.edge.visible = this.phase < 0.5;
      this.castShadows();
    }
    if (this.foil?.visible) {
      const u = (this.foil.material as THREE.ShaderMaterial).uniforms;
      u.uTime.value += dt;
      // dims with the card, and goes with it when it dissolves
      // a table card is lit and tone mapped, a hand card shows at its true colours: the sheen is matched to each
      u.uStrength.value = this.dissolve.uDissolve.value > 0 ? 0 : this.shade * (this.onTable ? 0.75 : 1);
    }
    // the speed ring breathes, so it reads as live rather than printed
    if (this.speedMark.visible) {
      const k = 0.5 + 0.5 * Math.sin(this.time * 2.6);
      (this.speedMark.material as THREE.MeshBasicMaterial).opacity = 0.7 + 0.3 * k;
      this.speedMark.scale.setScalar(0.97 + 0.06 * k);
    }
    const shadeTarget = this.dim ? 0.28 : 1;
    if (this.hurtT > 0 || this.shade !== shadeTarget) {
      this.hurtT = Math.max(0, this.hurtT - dt * 1.6);
      const k = this.hurtT * this.hurtT;
      this.shade += (shadeTarget - this.shade) * Math.min(1, dt * 8);
      if (Math.abs(this.shade - shadeTarget) < 0.01) this.shade = shadeTarget;
      const d = this.shade;
      this.frontMat.emissive.setRGB(d * (1 + k * 1.6), d * (1 - k * 0.6), d * (1 - k * 0.65));
      this.frontMat.color.setScalar(d);
    }
    // the 3D card's tint follows the printed face's (dimmed, or flushed red when hurt); one clock for them all
    if (this.rebuilt || this.sleeveFront || this.sleeveBack) {
      CLOCK.value = performance.now() / 1000;
      for (const m of this.blingMats()) m.uniforms.uTint.value.copy(this.frontMat.emissive);
    }
    // the hover tilt (a hand card under the pointer), easing in and back out
    if (!this.hovered) this.tiltTarget.set(0, 0);
    const tx = -this.tiltTarget.y * 0.6, ty = this.tiltTarget.x * 0.6;
    if (this.state.zone !== 'Hand') {
      // a card played from the hand is still hovered (the pointer hasn't moved off it): flat at once, or its tilt
      // sinks one side into the table until the pointer leaves
      this.tiltTarget.set(0, 0);
      this.tilter.rotation.set(0, 0, 0);
    } else if (this.tilter.rotation.x !== tx || this.tilter.rotation.y !== ty) {
      const k = Math.min(1, dt * 12);
      this.tilter.rotation.x += (tx - this.tilter.rotation.x) * k;
      this.tilter.rotation.y += (ty - this.tilter.rotation.y) * k;
      if (Math.abs(tx - this.tilter.rotation.x) < 1e-4 && Math.abs(ty - this.tilter.rotation.y) < 1e-4) this.tilter.rotation.set(tx, ty, 0);
    }
    const target = this.highlight === 'none' && !this.hovered ? 0 : 1;
    this.glowStrength += (target - this.glowStrength) * Math.min(1, dt * 10);
    const color = this.highlight === 'none' ? HOVER_COLOR : HIGHLIGHT_COLORS[this.highlight];
    // targets flicker like the design's fire frame; everything else breathes
    const pulse = this.highlight === 'target'
      ? 0.8 + 0.12 * Math.sin(this.time * 13.0) + 0.08 * Math.sin(this.time * 31.0 + 1.3)
      : 0.78 + 0.22 * Math.sin(this.time * 4.2);
    this.glowMat.color.copy(color).multiplyScalar(this.glowStrength * pulse);
    this.glow.visible = this.glowStrength > 0.01;

    // flyers float above the battlefield with a slow bob and sway (lower while tapped)
    const s = this.state;
    const flying = !!s.flying && s.zone === 'Battlefield' && s.visible && this.onTable;
    const host = this.floatWith;
    if (host && host.hoverH > 0.002 && s.zone === 'Battlefield' && this.onTable) {
      // a flyer's attachment rides along, a hair below it
      this.hoverH = host.hoverH;
      this.lift.position.copy(host.lift.position);
      this.lift.position.z += this.phase * 0.45 - 0.02;
      this.lift.rotation.copy(host.lift.rotation);
      return;
    }
    const want = flying && !this.grounded ? (s.tapped ? 1.0 : 2.2) : 0;
    this.hoverH += (want - this.hoverH) * Math.min(1, dt * (this.grounded ? 9 : 3));
    if (this.hoverH > 0.002) {
      const k = this.hoverH;
      this.lift.position.z = k + Math.sin(this.time * 1.7) * 0.11 * k + this.phase * 0.45;
      this.lift.rotation.x = Math.sin(this.time * 1.1 + 0.6) * 0.045 * k;
      this.lift.rotation.y = Math.cos(this.time * 0.9) * 0.05 * k;
    } else if (this.lift.position.z !== this.phase * 0.45) {
      this.lift.position.set(0, 0, this.phase * 0.45);
      this.lift.rotation.set(0, 0, 0);
    }
  }

  get meshes(): THREE.Object3D[] {
    return [this.front, this.back, this.edge];
  }

  dispose(): void {
    this.disposed = true;
    this.root.removeFromParent();
    this.frontMat.dispose();
    this.backMat.dispose();
    this.unsubSettings();
    if (this.rebuilt) releaseFace(this.rebuilt);
    for (const m of this.blingMats()) m.dispose();
    this.glowMat.dispose();
    this.badgeTex.dispose();
    this.status.dispose();
    // the tag's texture and shape are shared by every token
    (this.tokenTag.material as THREE.Material).dispose();
    (this.mustTag?.material as THREE.Material | undefined)?.dispose();
    ((this.castTag?.material as THREE.MeshBasicMaterial | undefined)?.map)?.dispose();
    (this.castTag?.material as THREE.Material | undefined)?.dispose();
    (this.foil?.material as THREE.Material | undefined)?.dispose();
  }
}

/**
 * A P/T counter's two numbers, signed. The bridge sends Forge's counter names ("+1/+1", "-0/-1");
 * enum-style keys ("P1P1", "M1M1") are understood too.
 */
function ptCounter(k: string): [number, number] | null {
  let m = /^([+\-−])(\d+)\/([+\-−])(\d+)$/.exec(k);
  if (!m) {
    const e = /^([PM])(\d)([PM])(\d)$/.exec(k);
    if (!e) return null;
    m = [k, e[1] === 'P' ? '+' : '-', e[2], e[3] === 'P' ? '+' : '-', e[4]] as unknown as RegExpExecArray;
  }
  const v = (sign: string, n: string) => (sign === '+' ? 1 : -1) * Number(n);
  return [v(m[1], m[2]), v(m[3], m[4])];
}

function prettyCounter(k: string): string {
  const pt = ptCounter(k);
  if (pt) return pt.map((n) => (n < 0 ? `−${-n}` : `+${n}`)).join('/');
  if (k.toUpperCase() === 'LOYALTY') return 'Loyalty';
  return k.charAt(0) + k.slice(1).toLowerCase();
}

interface KeywordIcon {
  glyph: string;
  bg: string;
  fg: string;
  /** it comes from a counter */
  ring?: boolean;
}

const KEYWORD_ICONS: Record<string, KeywordIcon> = {
  Haste: { glyph: '»', bg: '#e8552e', fg: '#fff' },
  Vigilance: { glyph: '◉', bg: '#f1e6c4', fg: '#3a2c10' },
  Trample: { glyph: '▲', bg: '#5c9c4a', fg: '#fff' },
  Deathtouch: { glyph: '☠', bg: '#3a2a46', fg: '#e8dcff' },
  Lifelink: { glyph: '♥', bg: '#f4f0e4', fg: '#c0281c' },
  'First Strike': { glyph: '1st', bg: '#d8c27a', fg: '#2a1d05' },
  'Double Strike': { glyph: '2×', bg: '#d8c27a', fg: '#2a1d05' },
  Reach: { glyph: '↟', bg: '#3f7d4e', fg: '#fff' },
  Menace: { glyph: '‼', bg: '#7a1d1d', fg: '#fff' },
  Hexproof: { glyph: '◈', bg: '#2f6fb0', fg: '#fff' },
  Shroud: { glyph: '◍', bg: '#4b5a6e', fg: '#fff' },
  Ward: { glyph: '⊕', bg: '#2b8fa3', fg: '#fff' },
  Protection: { glyph: 'PRO', bg: '#e9e2cf', fg: '#2a2418' },
  Infect: { glyph: '☣', bg: '#2e3b1c', fg: '#b8f05a' },
  Wither: { glyph: '-1', bg: '#4a3a52', fg: '#f0e0ff' },
  Persist: { glyph: '↺', bg: '#3d2f5c', fg: '#e8dcff' },
  Undying: { glyph: '↻', bg: '#5c2f2f', fg: '#ffe0d8' },
  Indestructible: { glyph: '◆', bg: '#9aa0aa', fg: '#1a1d22' },
  Defender: { glyph: '▣', bg: '#6c6255', fg: '#fff' },
  // prepared (Strixhaven): its spell is ready to cast — click the card
  Prepared: { glyph: '✦', bg: '#7a3fd0', fg: '#f3e6ff' },
};

/**
 * Small badges for keywords, and a red no-entry mark on a creature that can't block. A keyword it has from a
 * counter (a flying counter, a lifelink counter) wears a ring, and shows even where the keyword alone wouldn't
 * (flying shows by the card floating).
 */
function keywordIcons(s: CardState, fromCounters: Set<string> = new Set()): KeywordIcon[] {
  const out: KeywordIcon[] = [];
  if (s.cantBlock && !(s.keywords ?? []).includes('Defender') && !s.suspected) out.push({ glyph: '⊘', bg: '#c0281c', fg: '#fff' });
  for (const k of fromCounters) {
    const icon = KEYWORD_ICONS[k] ?? (k === 'Flying' ? FLYING_ICON : null);
    if (icon) out.push({ ...icon, ring: true });
  }
  for (const k of s.keywords ?? []) if (KEYWORD_ICONS[k] && !fromCounters.has(k)) out.push(KEYWORD_ICONS[k]);
  return out;
}
const FLYING_ICON: KeywordIcon = { glyph: '⇑', bg: '#5aa2d8', fg: '#fff' };
