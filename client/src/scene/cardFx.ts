import * as THREE from 'three';
import gsap from 'gsap';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

/**
 * The card effects' 3D pieces (effects/, built in Blender and exported for the web: a shield, a void hand that grabs, a
 * claw of four talons, a dagger, a tornado's funnel) and the effects made of them:
 *   indestructible: a translucent phantasmal shield standing over the card (cardStatus.ts asks for it)
 *   exile: a portal opens on the card, a hand reaches out of it, grabs the card and drags it down into the void,
 *          the card twisting and shrinking as it goes, and the portal closes
 *   a green destroy: a phantasmal claw rakes across the card, leaving four glowing gashes
 *   a black destroy: two daggers are thrown, one after the other, from what cast it into the card
 *   Chaos Warp: a red swirl opens under the card and swallows it, twisting; then turns back, and what was revealed
 *          rises out of it before it shrinks to nothing
 *   an overloaded Cyclonic Rift: tornadoes spin out from the caster's side across everyone else's and away
 * Each is a promise that resolves when the card may carry on (to its graveyard, exile, library, hand).
 */

let templates: Map<string, THREE.Object3D> | null = null;
let loading: Promise<Map<string, THREE.Object3D>> | null = null;

/** Starts loading the effects' models (once); resolves with them by name (Shield, Hand, Claw, Dagger, Tornado). */
export function loadFxModels(): Promise<Map<string, THREE.Object3D>> {
  if (loading) return loading;
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  loading = loader.loadAsync('/fx/effects.glb').then((gltf) => {
    const t = new Map<string, THREE.Object3D>();
    for (const name of ['Shield', 'Hand', 'Claw', 'Dagger', 'Tornado']) {
      const n = gltf.scene.getObjectByName(name);
      if (n) t.set(name, n);
    }
    templates = t;
    return t;
  }).catch((err) => {
    console.warn('[fx] models failed to load', err);
    templates = new Map();
    return templates;
  });
  return loading;
}

/**
 * A model by name, if loaded, in your material: a group to place and turn, holding a copy of the model's node. The copy
 * keeps the node's own transform, which undoes the GLB's quantisation (meshopt stores each mesh in a small normalised
 * box and scales it back on the node: the geometry alone is the wrong size and place). The model's first mesh is in
 * userData.mesh (the hand's morph target is on it).
 */
export function fxPiece(name: string, mat: THREE.Material): THREE.Group | null {
  const t = templates?.get(name);
  if (!t) return null;
  const piece = t.clone(true);
  const g = new THREE.Group();
  g.add(piece);
  piece.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.material = mat;
    g.userData.mesh ??= m;
  });
  return g;
}

// ---- shaders ---------------------------------------------------------------------------------------------------------

const NOISE = /* glsl */ `
  float h3(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
  float n3(vec3 p) {
    vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(h3(i), h3(i + vec3(1, 0, 0)), f.x), mix(h3(i + vec3(0, 1, 0)), h3(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(h3(i + vec3(0, 0, 1)), h3(i + vec3(1, 0, 1)), f.x), mix(h3(i + vec3(0, 1, 1)), h3(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
`;

/** the clock the effects' shaders share */
const CLOCK = { value: 0 };
export function tickFx(dt: number): void {
  CLOCK.value += dt;
}

export interface PhantasmOptions {
  core: THREE.ColorRepresentation;
  rim: THREE.ColorRepresentation;
  /** how much the body glows, beside its rim (0..1) */
  fill?: number;
  /** how tight the rim is (higher, thinner) */
  rimPow?: number;
  /** how fast its energy flows */
  flow?: number;
  /** a faint hexagonal weave through it (the shield) */
  hex?: number;
  opacity?: number;
  /** add: glows onto what's behind (dark backgrounds); normal (the default): a tinted, see-through body, so it reads
   *  over bright cards and floors too */
  blend?: 'add' | 'normal';
}

/**
 * Something not quite there: lit from within, brightest at its rim (where the eye looks across its surface), a slow
 * energy drifting through it, drawn additively so whatever's behind shows through. Bends with morph targets (the hand).
 */
export function phantasm(o: PhantasmOptions): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: CLOCK,
      uCore: { value: new THREE.Color(o.core) },
      uRim: { value: new THREE.Color(o.rim) },
      uFill: { value: o.fill ?? 0.25 },
      uRimPow: { value: o.rimPow ?? 2.2 },
      uFlow: { value: o.flow ?? 0.6 },
      uHex: { value: o.hex ?? 0 },
      uOpacity: { value: o.opacity ?? 1 },
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <morphtarget_pars_vertex>
      varying vec3 vN; varying vec3 vV; varying vec3 vP; varying vec2 vUv;
      void main() {
        vUv = uv;
        #include <beginnormal_vertex>
        #include <morphnormal_vertex>
        #include <begin_vertex>
        #include <morphtarget_vertex>
        vec4 mv = modelViewMatrix * vec4(transformed, 1.0);
        vN = normalize(normalMatrix * objectNormal);
        vV = normalize(-mv.xyz);
        vP = transformed;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform vec3 uCore; uniform vec3 uRim; uniform float uFill; uniform float uRimPow;
      uniform float uFlow; uniform float uHex; uniform float uOpacity;
      varying vec3 vN; varying vec3 vV; varying vec3 vP; varying vec2 vUv;
      ${NOISE}
      float hexLines(vec2 p) {
        vec2 r = vec2(1.0, 1.7320508); vec2 h = r * 0.5;
        vec2 a = mod(p, r) - h; vec2 b = mod(p - h, r) - h;
        vec2 g = dot(a, a) < dot(b, b) ? a : b;
        vec2 q = abs(g); float d = max(dot(q, normalize(vec2(1.0, 1.7320508))), q.x);
        return smoothstep(0.43, 0.5, d);
      }
      void main() {
        float fres = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), uRimPow);
        float n = n3(vP * 2.2 + vec3(0.0, -uTime * uFlow, uTime * uFlow * 0.4)) * 0.65 + n3(vP * 5.0 - uTime * uFlow * 0.7) * 0.35;
        // (steady, a gentle shimmer running through it: it never fades out)
        float hex = uHex > 0.0 ? hexLines(vP.xz * 3.2) * (0.85 + 0.15 * sin(uTime * 1.6 + vP.z * 2.0)) * uHex : 0.0;
        // the shield (uHex on): its raised rim and its boss lit (read from the model's own height, so they show however
        // squarely the camera looks at it), and now and then a sheen sweeping across its face
        float edge = 0.0, sheen = 0.0;
        if (uHex > 0.0) {
          // (the model's u: how far out from its centre, 1 at its edge; -1 on the boss)
          float out_ = vUv.x;
          edge = out_ < -0.5 ? 0.55 : smoothstep(0.935, 0.985, out_);
          float sweep = mod(uTime * 0.9, 5.0) - 2.5;
          sheen = smoothstep(0.16, 0.0, abs(vP.x * 0.6 - vP.z * 0.8 - sweep)) * 0.6 * step(-0.5, out_);
        }
        vec3 col = mix(uCore, uRim, clamp(fres + hex + edge + sheen, 0.0, 1.0)) * (0.75 + 0.5 * n);
        float a = (uFill * (0.45 + 0.55 * n) + fres + hex * 0.6 + edge * 0.75 + sheen * 0.5) * uOpacity;
        gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
      }`,
    transparent: true,
    depthWrite: false,
    blending: o.blend === 'add' ? THREE.AdditiveBlending : THREE.NormalBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

/**
 * A vortex on a disc (r 1): spiral arms turning about a dark heart, a bright rim; uOpen scales it in and out, uDir is
 * which way it turns. kind 0: the void (violet and black, exile); kind 1: chaos (red, orange and gold, Chaos Warp).
 */
function vortexMaterial(kind: 0 | 1): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: CLOCK, uOpen: { value: 0 }, uDir: { value: 1 }, uKind: { value: kind } },
    vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform float uOpen; uniform float uDir; uniform float uKind;
      varying vec2 vUv;
      ${NOISE}
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p) / max(uOpen, 0.001);
        if (r > 1.0) discard;
        float a = atan(p.y, p.x);
        float t = uTime * uDir;
        // spiral arms, wound tighter toward the heart, turning; broken up by noise so they churn
        float arms = sin(a * 4.0 + log(r + 0.02) * 7.0 - t * 5.0);
        float churn = n3(vec3(p * 3.0, t * 0.8)) * 0.6 + n3(vec3(p * 7.0, -t * 1.3)) * 0.4;
        float spiral = smoothstep(0.1, 0.9, arms * 0.5 + 0.5 + (churn - 0.5) * 0.7);
        float rim = smoothstep(0.78, 0.97, r) * smoothstep(1.0, 0.95, r);
        float heart = smoothstep(0.55, 0.0, r);
        vec3 col; float alpha;
        if (uKind < 0.5) {
          // the void: near-black indigo, thin violet arms glowing as they wind into a heart that's utterly dark, a
          // bright violet rim
          float thin = smoothstep(0.72, 0.95, arms * 0.5 + 0.5 + (churn - 0.5) * 0.5);
          col = vec3(0.012, 0.0, 0.03) + vec3(0.55, 0.22, 1.0) * thin * (1.0 - heart) * (0.4 + 0.8 * r);
          col += vec3(0.8, 0.6, 1.0) * rim * 1.7;
          alpha = smoothstep(1.0, 0.9, r) + rim;
        } else {
          // chaos: deep crimson, fiery arms wheeling into a near-black heart, a gold rim (pitched low: the scene's
          // exposure and glow lift it, and pale it would read as orange cream)
          float fire = smoothstep(0.55, 0.95, arms * 0.5 + 0.5 + (churn - 0.5) * 0.6);
          col = mix(vec3(0.14, 0.0, 0.0), vec3(0.32, 0.01, 0.005), spiral);
          col += mix(vec3(0.7, 0.05, 0.0), vec3(0.85, 0.32, 0.02), churn) * fire * (1.0 - heart);
          col *= 1.0 - heart * 0.85;
          col += vec3(0.95, 0.55, 0.12) * rim * 1.1;
          alpha = smoothstep(1.0, 0.88, r) + rim;
        }
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
      }`,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
}

/** Four claw gashes across a card (its plane, 2.5 by 3.5), torn along dir as uProg goes 0..1, glowing then cooling. */
function gashMaterial(dir: THREE.Vector2): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uProg: { value: 0 }, uGlow: { value: 1 }, uDir: { value: dir.clone().normalize() }, uFade: { value: 1 } },
    vertexShader: /* glsl */ `varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uProg; uniform float uGlow; uniform vec2 uDir; uniform float uFade;
      varying vec2 vP;
      float h(float x) { return fract(sin(x * 91.7) * 43758.5); }
      void main() {
        vec2 d = uDir, nrm = vec2(-d.y, d.x);
        float s = dot(vP, d), q = dot(vP, nrm);
        float cut = 0.0, edge = 0.0;
        for (int i = 0; i < 4; i++) {
          float fi = float(i);
          float off = (fi - 1.5) * 0.42 + (h(fi) - 0.5) * 0.08;
          // each gash a long tapering tear, its length along the swipe, a little ragged
          float len = 2.0 + h(fi + 3.0) * 0.5;
          float u = (s + len * 0.5) / len;
          if (u < 0.0 || u > 1.0 || u > uProg * 1.25 - fi * 0.06) continue;
          float w = 0.085 * pow(sin(3.14159 * u), 0.7) * (0.85 + 0.3 * h(floor(u * 18.0) + fi * 7.0));
          float dist = abs(q - off - sin(u * 3.0 + fi) * 0.05);
          cut = max(cut, smoothstep(w, w * 0.45, dist));
          edge = max(edge, smoothstep(w * 2.6, w, dist) * (1.0 - smoothstep(w * 0.45, 0.0, dist)));
        }
        vec3 col = mix(vec3(0.35, 1.0, 0.3) * (0.6 + 1.4 * uGlow), vec3(0.03, 0.05, 0.02), cut);
        float a = max(cut * 0.95, edge * (0.25 + 0.75 * uGlow)) * uFade;
        if (a < 0.01) discard;
        gl_FragColor = vec4(col, a);
      }`,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
}

/** The tornado's look: pale streaks of wind wound round the funnel, scrolling up and round, thin at its top and foot. */
function windMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: CLOCK, uOpacity: { value: 0 } },
    vertexShader: /* glsl */ `varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main() { vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform float uOpacity;
      varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      ${NOISE}
      void main() {
        float u = vUv.x, v = vUv.y;
        float streak = n3(vec3(u * 9.0 + v * 4.0 - uTime * 2.2, v * 5.0 - uTime * 3.0, 0.0)) * 0.7 + n3(vec3(u * 23.0 - uTime * 4.0, v * 11.0, 1.0)) * 0.3;
        streak = smoothstep(0.42, 0.85, streak);
        float edge = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 1.5);
        float ends = smoothstep(0.0, 0.12, v) * smoothstep(1.0, 0.55, v);
        // dusty grey-blue wind with paler streaks wound through it (seen against a sunlit floor as well as a dark one;
        // kept under the glow pass's threshold, or the funnel blooms into a white blob)
        vec3 col = mix(vec3(0.36, 0.42, 0.5), vec3(0.72, 0.78, 0.86), streak);
        col = mix(col, col * vec3(0.85, 0.8, 0.72), smoothstep(0.35, 0.0, v));
        float a = (0.22 + streak * 0.5 + edge * 0.3) * ends * uOpacity;
        gl_FragColor = vec4(col, clamp(a, 0.0, 0.8));
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

// ---- the effects -------------------------------------------------------------------------------------------------------

/** What the effects need of the table: the scene, a way to wait out time at the table's pace, sparks. */
export interface FxHost {
  scene: THREE.Scene;
  renderer: THREE.WebGLRenderer;
  /** seconds of effect time → real seconds (the table speeds up when it's behind) */
  timeScale(): number;
  /** a burst of coloured sparks at a point (Magic.burst) */
  burst(at: THREE.Vector3, colors: string, size: number): void;
  /** a wisp of coloured smoke left at a point (Magic.trail) */
  trail(at: THREE.Vector3, colors: string, size: number): void;
  sound: { exile(pan?: number): void; whoosh(pan?: number): void; hit(amount: number, onPlayer: boolean, pan?: number): void; rumble(pan?: number): void };
  pan(at: THREE.Vector3): number;
}

/** The parts of a card an effect moves: its root (where it lies) and body (a layer for wobble and tricks). */
export interface FxCard {
  root: THREE.Object3D;
  body: THREE.Object3D;
  setDissolve(v: number, edge?: string): void;
}

const tween = (target: object, vars: gsap.TweenVars): Promise<void> => new Promise((resolve) => gsap.to(target, { ...vars, onComplete: () => resolve() }));

/** Raises a card a little off the table for an effect, clear of its neighbours (they would cut into the effect). */
function lift(card: FxCard, by: number, duration: number): void {
  gsap.to(card.root.position, { y: card.root.position.y + by, duration, ease: 'power2.out' });
}
const wait = (s: number): Promise<void> => new Promise((r) => setTimeout(r, s * 1000));

export class CardFx {
  private env: THREE.Texture | null = null;

  constructor(private readonly host: FxHost) {
    void loadFxModels();
  }

  /** Effect seconds to real ones. The table plays faster when it's behind (up to 1.75x), but these are the moments a
   *  player wants to see: they speed up by a tenth at most. */
  private ts(s: number): number {
    return s / Math.min(this.host.timeScale(), 1.1);
  }

  /** a soft studio environment for the daggers' steel to reflect (made once) */
  private steelEnv(): THREE.Texture {
    if (!this.env) {
      const pmrem = new THREE.PMREMGenerator(this.host.renderer);
      this.env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      pmrem.dispose();
    }
    return this.env;
  }

  /**
   * A targeted exile: the void opens on the card, a hand reaches out of it, closes on the card and drags it down; the
   * card twists and shrinks into the dark, and the void closes behind it. Resolves with the card gone from sight.
   */
  async exile(card: FxCard): Promise<void> {
    await loadFxModels();
    const root = card.root;
    const at = root.getWorldPosition(new THREE.Vector3());
    this.host.sound.exile(this.host.pan(at));
    // about two seconds in all: the void opens on the card (lifted clear of its neighbours, the void drawn over them)
    lift(card, 0.5, this.ts(0.2));
    const vortex = vortexMaterial(0);
    vortex.depthTest = false;
    const portal = new THREE.Mesh(new THREE.CircleGeometry(1.35, 64), vortex);
    portal.position.z = 0.08;
    portal.renderOrder = 20;
    root.add(portal);
    const pu = vortex.uniforms;
    await tween(pu.uOpen, { value: 1, duration: this.ts(0.25), ease: 'back.out(1.6)' });
    // a pale hand reaches up out of it, open, trembling, grasping for help (the model's arm is +y: turned onto the
    // card's normal and leant toward the card's top, so the camera above sees it in profile rather than end-on)
    const handMat = phantasm({ core: '#9f7fe0', rim: '#ffffff', fill: 0.7, rimPow: 1.5, flow: 0.9 });
    const hand = fxPiece('Hand', handMat);
    const handMesh = hand?.userData.mesh as THREE.Mesh | undefined;
    const upright = Math.PI / 2;
    let stopTremble = () => {};
    if (hand && handMesh) {
      handMesh.morphTargetInfluences = [0];
      handMesh.renderOrder = 21;
      hand.rotation.set(upright - 0.5, 0, 0);
      hand.position.set(0, -0.4, -3.4);
      root.add(hand);
      await tween(hand.position, { z: 0.35, y: 0.1, duration: this.ts(0.45), ease: 'power2.out' });
      // trembling, the fingers flexing a little as it reaches: never closing
      const base = { x: hand.rotation.x, z: hand.rotation.z };
      const tremble = () => {
        hand.rotation.x = base.x + (Math.random() - 0.5) * 0.08;
        hand.rotation.z = base.z + (Math.random() - 0.5) * 0.1;
        handMesh.morphTargetInfluences![0] = 0.12 + 0.12 * Math.sin(performance.now() * 0.02);
      };
      gsap.ticker.add(tremble);
      stopTremble = () => gsap.ticker.remove(tremble);
      await tween(base, { x: upright - 0.85, duration: this.ts(0.45), ease: 'sine.inOut' });
    }
    // dragged back down, still reaching, the card twisting and shrinking after it into the dark
    const st = { v: 0 };
    const pull = this.ts(0.55);
    if (hand) gsap.to(hand.position, { z: -3.6, y: -0.4, duration: pull, ease: 'power3.in' });
    gsap.to(card.body.rotation, { z: Math.PI * 3, duration: pull, ease: 'power2.in' });
    gsap.to(card.body.scale, { x: 0.02, y: 0.02, z: 0.02, duration: pull, ease: 'power3.in' });
    gsap.to(card.body.position, { z: -0.3, duration: pull, ease: 'power2.in' });
    await tween(st, { v: 0.55, duration: pull, ease: 'power1.in', onUpdate: () => card.setDissolve(st.v, '#a46bff') });
    stopTremble();
    if (hand) root.remove(hand);
    handMat.dispose();
    this.host.burst(at.clone().setY(at.y + 0.6), 'UB', 0.6);
    await tween(pu.uOpen, { value: 0, duration: this.ts(0.22), ease: 'power2.in' });
    root.remove(portal);
    portal.geometry.dispose();
    vortex.dispose();
    // the body back to rest, out of sight: whoever places the card next shows it again
    card.body.rotation.set(0, 0, 0);
    card.body.position.set(0, 0, 0);
    card.body.scale.setScalar(1);
    card.setDissolve(0);
  }

  /**
   * A green destroy: a phantasmal claw rakes across the card from its top corner to the opposite foot, its talons
   * dragging through the face, and four gashes tear open behind them, glowing green and cooling. The gashes stay on
   * the card (it dies with them); returns a function that clears them.
   */
  async claw(card: FxCard): Promise<() => void> {
    await loadFxModels();
    const root = card.root;
    const at = root.getWorldPosition(new THREE.Vector3());
    // lifted clear of its neighbours, so none cuts into the claw or the gashes before it's gone
    lift(card, 0.5, this.ts(0.15));
    const right = Math.random() < 0.5 ? 1 : -1;
    const from = new THREE.Vector3(1.7 * right, 2.5, 1.4), to = new THREE.Vector3(-1.7 * right, -2.5, 1.4);
    const dir = new THREE.Vector2(to.x - from.x, to.y - from.y).normalize();
    const gash = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 3.5), gashMaterial(dir));
    gash.position.z = 0.06;
    gash.renderOrder = 4;
    root.add(gash);
    const gu = (gash.material as THREE.ShaderMaterial).uniforms;
    const clawMat = phantasm({ core: '#123d0a', rim: '#d4ffb0', fill: 0.62, rimPow: 1.5, flow: 1.4, opacity: 0 });
    const claw = fxPiece('Claw', clawMat);
    if (claw) {
      // talons pointing into the face, their hook leading along the swipe
      claw.rotation.order = 'ZXY';
      claw.rotation.set(Math.PI / 2, 0, Math.atan2(dir.y, dir.x) - Math.PI / 2);
      claw.position.copy(from);
      claw.scale.setScalar(1.1);
      (claw.userData.mesh as THREE.Mesh).renderOrder = 6;
      root.add(claw);
      await tween(clawMat.uniforms.uOpacity, { value: 1, duration: this.ts(0.15) });
    }
    this.host.sound.whoosh(this.host.pan(at));
    const swipe = this.ts(0.32);
    if (claw) {
      // down through the face at the middle of the swipe and out again
      const st = { t: 0 };
      gsap.to(st, {
        t: 1, duration: swipe, ease: 'power2.in',
        onUpdate: () => {
          claw!.position.lerpVectors(from, to, st.t);
          claw!.position.z = 1.4 - 1.25 * Math.sin(Math.PI * st.t);
        },
      });
    }
    await tween(gu.uProg, { value: 1, duration: swipe, ease: 'power2.in' });
    this.host.sound.hit(3, false, this.host.pan(at));
    this.host.burst(at.clone().setY(at.y + 0.3), 'G', 0.7);
    gsap.fromTo(card.body.position, { y: 0.08 }, { y: -0.04, duration: this.ts(0.06), yoyo: true, repeat: 2, onComplete: () => void (card.body.position.y = 0) });
    if (claw) {
      gsap.to(claw.position, { x: to.x * 1.3, y: to.y * 1.3, z: 2.2, duration: this.ts(0.25), ease: 'power1.out' });
      await tween(clawMat.uniforms.uOpacity, { value: 0, duration: this.ts(0.25) });
      root.remove(claw);
    }
    clawMat.dispose();
    gsap.to(gu.uGlow, { value: 0.15, duration: this.ts(0.6) });
    await wait(this.ts(0.25));
    return () => {
      root.remove(gash);
      gash.geometry.dispose();
      (gash.material as THREE.Material).dispose();
    };
  }

  /**
   * A black destroy: two daggers thrown from `from` (what cast it) into the card, the second a beat after the first, each
   * tumbling in an arc and coming round point-first to stab into the face: it stands out of the card, leaning back toward
   * the thrower, a third of its blade buried (under the card and the floor, which hide it). The card jolts at each. They
   * stay in it (it dies with them in); returns a function that clears them.
   */
  async daggers(card: FxCard, from: THREE.Vector3): Promise<() => void> {
    await loadFxModels();
    const root = card.root;
    const thrown: THREE.Object3D[] = [];
    if (!templates?.get('Dagger')) return () => {};
    /** `at`: where on the face it goes in (card units, x across, y up the card); `steep`: its angle off the face */
    const one = async (delay: number, at: THREE.Vector2, lean: number, steep: number) => {
      await wait(this.ts(delay));
      const t = loadedDagger(this.steelEnv());
      if (!t) return;
      this.host.scene.add(t);
      root.updateWorldMatrix(true, false);
      // where the blade enters the face, and the face's outward normal, in the world
      const hit = new THREE.Vector3(at.x, at.y, 0.01).applyMatrix4(root.matrixWorld);
      const normal = new THREE.Vector3(0, 0, 1).transformDirection(root.matrixWorld);
      // the way it travels, across the face: from the thrower toward the card (straight down: any way will do)
      const across = hit.clone().sub(from).projectOnPlane(normal);
      if (across.lengthSq() < 1e-4) across.set(at.x, 0, -1).projectOnPlane(normal);
      across.normalize();
      // the stab: along `across`, dipping `steep` into the face (the point is the model's +y)
      const dir = across.clone().multiplyScalar(Math.cos(steep)).addScaledVector(normal, -Math.sin(steep)).normalize();
      // the guard stops short of the face by all but the buried part of the blade (blade: 0.05 to 1.1 model units)
      const land = hit.clone().addScaledVector(dir, -(1.1 - 0.05 - BURIED) * DAGGER_SCALE);
      const start = from.clone();
      // up and over, then down the line of the stab for its last stretch, so it arrives point-first along it
      const c1 = start.clone().lerp(land, 0.35).addScaledVector(normal, 3.5);
      const c2 = land.clone().addScaledVector(dir, -4.5);
      const curve = new THREE.CubicBezierCurve3(start, c1, c2, land);
      const st = { t: 0 };
      // it appears at the source first, a glint and a breath, so the eye finds it before it flies
      t.position.copy(start);
      t.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), curve.getTangent(0).normalize());
      t.scale.multiplyScalar(0.01);
      const full = DAGGER_SCALE;
      this.host.burst(start, 'B', 0.5);
      await tween(t.scale, { x: full, y: full, z: full, duration: this.ts(0.18), ease: 'back.out(2)' });
      this.host.sound.whoosh(this.host.pan(hit));
      const dur = this.ts(0.75);
      await tween(st, {
        t: 1, duration: dur, ease: 'power1.in',
        onUpdate: () => {
          const p = curve.getPoint(st.t), tan = curve.getTangent(st.t).normalize();
          t.position.copy(p);
          // thrown like an assassin's knife: tumbling end over end in flight (about the axis across its flight), whole
          // turns, so it comes round point-first (the model's +y) just as it lands
          t.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tan);
          t.rotateX(-(1 - st.t) * Math.PI * 2 * 3);
          this.host.trail(p, 'B', 0.55);
        },
      });
      // the last of the tumble put right: exactly along the stab
      t.position.copy(land);
      t.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      // sunk into the face: keep it with the card (re-parented, in place), the point buried, quivering as it bites
      root.attach(t);
      const rest = t.quaternion.clone();
      const wobble = { a: 1 };
      const axis = new THREE.Vector3().crossVectors(dir, normal).normalize().transformDirection(root.matrixWorld.clone().invert());
      gsap.to(wobble, {
        a: 0, duration: this.ts(0.5), ease: 'power2.out',
        onUpdate: () => {
          t.quaternion.copy(rest).premultiply(new THREE.Quaternion().setFromAxisAngle(axis, Math.sin((1 - wobble.a) * 38) * 0.07 * wobble.a));
        },
      });
      this.host.sound.hit(4, false, this.host.pan(hit));
      this.host.burst(hit, 'B', 0.5);
      gsap.fromTo(card.body.rotation, { z: lean * 0.08 }, { z: 0, duration: this.ts(0.25), ease: 'elastic.out(1, 0.4)' });
      thrown.push(t);
    };
    await Promise.all([one(0, new THREE.Vector2(-0.45, 0.55), -1, 1.05), one(0.35, new THREE.Vector2(0.5, -0.4), 1, 1.2)]);
    // both in: a beat before it dies, so they're seen sunk in it
    await wait(this.ts(0.45));
    return () => {
      for (const t of thrown) {
        t.removeFromParent();
      }
    };
  }

  /**
   * Chaos Warp, first half: a red swirl opens under the card and swallows it, the card spinning and shrinking as it's
   * pulled down. Returns the swirl, to give back what was revealed (rise) and close.
   */
  async warpSwallow(card: FxCard): Promise<WarpSwirl> {
    const root = card.root;
    const at = root.getWorldPosition(new THREE.Vector3());
    const size = root.scale.x * 2.2;
    const swirl = new THREE.Mesh(new THREE.CircleGeometry(1, 64), vortexMaterial(1));
    swirl.rotation.x = -Math.PI / 2;
    swirl.position.set(at.x, 0.03, at.z);
    swirl.scale.setScalar(size);
    swirl.renderOrder = 3;
    this.host.scene.add(swirl);
    const u = (swirl.material as THREE.ShaderMaterial).uniforms;
    this.host.sound.rumble(this.host.pan(at));
    await tween(u.uOpen, { value: 1, duration: this.ts(0.35), ease: 'back.out(1.4)' });
    const helper = new WarpSwirl(swirl, u, this.host, (s) => this.ts(s));
    await helper.transform(card, 'in');
    root.visible = false;
    return helper;
  }

  /**
   * An overloaded Cyclonic Rift: tornadoes spin out from the caster's side (from) toward each other player's (toward)
   * and on, off the edge of the table. Resolves once they're gone. `speed` (units a second) tells the cards they pass
   * over when to go.
   */
  async rift(from: THREE.Vector3, toward: THREE.Vector3[], speed: number): Promise<void> {
    await loadFxModels();
    if (!templates?.get('Tornado')) return;
    this.host.sound.rumble(this.host.pan(from));
    const runs = toward.flatMap((to, i) => {
      // one down each lane, and a smaller one fanning off it
      const d = to.clone().sub(from).setY(0).normalize();
      const side = new THREE.Vector3(-d.z, 0, d.x);
      return [{ d, off: 0, scale: 0.6, delay: i * 0.12 }, { d: d.clone().addScaledVector(side, 0.35).normalize(), off: 0, scale: 0.44, delay: i * 0.12 + 0.22 }];
    });
    await Promise.all(runs.map(async (r) => {
      await wait(this.ts(r.delay));
      // tall (the camera looks steeply down: a squat funnel reads as a circle) and leaning into the way it goes
      const wind = windMaterial();
      const t = fxPiece('Tornado', wind)!;
      (t.userData.mesh as THREE.Mesh).renderOrder = 8;
      const lean = new THREE.Group();
      lean.position.copy(from).setY(0);
      lean.add(t);
      t.scale.set(r.scale, r.scale * 1.7, r.scale);
      lean.rotation.set(r.d.z * 0.22, 0, -r.d.x * 0.22);
      this.host.scene.add(lean);
      const u = wind.uniforms;
      const dist = 75;
      const dur = this.ts(dist / speed);
      this.host.sound.whoosh(this.host.pan(from));
      gsap.to(u.uOpacity, { value: 1, duration: this.ts(0.25) });
      gsap.to(t.rotation, { y: -Math.PI * 2 * (dist / speed) * 1.6, duration: dur, ease: 'none' });
      const end = from.clone().setY(0).addScaledVector(r.d, dist);
      const st = { t: 0 };
      await tween(st, {
        t: 1, duration: dur, ease: 'power1.in',
        onUpdate: () => {
          lean.position.lerpVectors(from.clone().setY(0), end, st.t);
          // it wanders as it goes, kicking up dust at its foot
          lean.position.x += Math.sin(st.t * 9 + r.scale * 10) * 0.6;
          this.host.trail(lean.position.clone().setY(0.25), 'C', 0.9);
        },
      });
      await tween(u.uOpacity, { value: 0, duration: this.ts(0.2) });
      lean.removeFromParent();
      wind.dispose();
    }));
  }

  /** A bounced card caught by the Rift's wind: lifted, spinning, before it flies home. */
  async swept(card: FxCard, delay: number): Promise<void> {
    await wait(this.ts(delay));
    const lift = this.ts(0.4);
    gsap.to(card.body.rotation, { z: Math.PI * 4, duration: lift, ease: 'power1.in' });
    await tween(card.body.position, { z: 1.6, duration: lift, ease: 'power2.out' });
    card.body.rotation.z = 0;
    card.body.position.z = 0;
  }
}

/** Chaos Warp's swirl, between swallowing the card and closing: it can give back what was revealed. */
export class WarpSwirl {
  constructor(
    private readonly mesh: THREE.Mesh,
    private readonly u: Record<string, THREE.IUniform>,
    private readonly host: FxHost,
    private readonly ts: (s: number) => number,
  ) {}

  get centre(): THREE.Vector3 {
    return this.mesh.position.clone();
  }

  /**
   * The swirl turns back and gives up what was revealed (a card put onto the battlefield, or none): it rises out of the
   * swirl spinning the other way and growing, then goes to its place; the swirl shrinks to nothing.
   */
  async rise(card: FxCard | null, place: (() => void) | null): Promise<void> {
    await tween(this.u.uDir, { value: -1, duration: this.ts(0.3) });
    if (card) {
      await this.transform(card, 'out');
      place?.();
    }
    await tween(this.u.uOpen, { value: 0, duration: this.ts(0.45), ease: 'power2.in' });
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }

  /**
   * The card transformed by the swirl. In: it lifts and tilts into the vortex, its edges catching fire, stretches as it's
   * drawn in, then spirals round and down into the heart, spinning, shrinking and burning away, trailing fire. Out:
   * the same, backward: out of the heart, spiralling up and outward, re-forming as it comes, to rest over the swirl.
   */
  async transform(card: FxCard, dir: 'in' | 'out'): Promise<void> {
    const root = card.root;
    const c = this.mesh.position;
    const R = this.mesh.scale.x * 0.55;
    const restY = dir === 'in' ? root.position.y : root.position.y;
    const k = { t: dir === 'in' ? 0 : 1 };
    const burn = '#ff4a1a';
    if (dir === 'out') {
      root.position.set(c.x, restY - 0.6, c.z);
      root.visible = true;
    }
    // t 0 (whole, resting) .. 1 (gone into the heart)
    const pose = () => {
      const t = k.t;
      // first a third: lift, tilt and stretch; then the spiral in
      const a = Math.min(1, t / 0.3), s = Math.max(0, (t - 0.3) / 0.7);
      const ang = s * Math.PI * 3.2;
      const r = R * Math.sin(Math.PI * Math.min(1, s * 1.15)) * (1 - s * 0.6);
      root.position.set(c.x + Math.cos(ang) * r, restY + 0.5 * a - 1.1 * s * s, c.z + Math.sin(ang) * r);
      card.body.rotation.set(0.7 * a * (1 - s * 0.5), 0, -Math.PI * 5 * s * s - 0.4 * a);
      const shrink = 1 - 0.95 * s;
      card.body.scale.set(shrink * (1 - 0.35 * a + 0.25 * s), shrink * (1 + 0.3 * a), shrink);
      card.setDissolve(0.12 * a + 0.6 * s, burn);
      if (s > 0 && s < 0.97) this.host.trail(root.position.clone(), 'R', 0.8);
    };
    pose();
    await tween(k, { t: dir === 'in' ? 1 : 0, duration: this.ts(dir === 'in' ? 1.1 : 1.0), ease: dir === 'in' ? 'power1.in' : 'power1.out', onUpdate: pose });
    if (dir === 'in') this.host.burst(c.clone().setY(0.3), 'R', 0.8);
    card.body.rotation.set(0, 0, 0);
    card.body.scale.setScalar(1);
    card.setDissolve(0);
    root.position.set(c.x, restY, c.z);
  }
}

/** The thrown daggers' size: the model is a little over a unit long, guard to point, so about 3.5 here, a card's height. */
const DAGGER_SCALE = 3.2;
/** how much of the blade (model units, of its 1.05) is buried in the card when it's stabbed in */
const BURIED = 0.35;

/** A dagger, with its materials, ready to throw (the GLB's steel given an environment to shine in). */
function loadedDagger(env: THREE.Texture): THREE.Object3D | null {
  const t = templates?.get('Dagger');
  if (!t) return null;
  const d = t.clone(true);
  d.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (m && m.isMeshStandardMaterial) {
      const c = m.clone();
      c.envMap = env;
      c.envMapIntensity = 1.2;
      (o as THREE.Mesh).material = c;
    }
  });
  d.scale.setScalar(DAGGER_SCALE);
  // a shadowy aura round it, so it reads in flight against anything: the dagger's own shape, a little larger, violet-black
  const shells: THREE.Mesh[] = [];
  d.traverse((o) => { if ((o as THREE.Mesh).isMesh) shells.push(o as THREE.Mesh); });
  const aura = phantasm({ core: '#12001f', rim: '#b070ff', fill: 0.35, rimPow: 1.4, flow: 2.0, opacity: 0.8 });
  for (const m of shells) {
    const s = new THREE.Mesh(m.geometry, aura);
    s.scale.setScalar(1.35);
    s.renderOrder = 7;
    m.add(s);
  }
  return d;
}
