import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { Stage } from './stage';
import { settings } from '../settings';
import { Clouds, type CloudOptions } from './clouds';

/**
 * A Blender-built arena's set round the table (arenas/<name>: props built and baked in Blender, exported through
 * blender-to-web into one GLB, a named node per prop), and the sunlight in its air.
 *
 * There is no fixed room: the props stand round the box the players' mats cover (each arena's placements(), which its
 * lookdev.py mirrors to render the look), so the arena fits a duel and a four-player table alike. Tall props stand
 * only at the far corners: the camera sits off your end of the table, and on your side they rose toward it as great
 * blocks over the hand. Some props carry a light (a flickering point light, and a warm pool on the floor: uSpots).
 * GLB axes: the props face -z (toward the top of the screen) as built.
 *
 * The light: beams slanting down through the air onto the pools of sunlight baked into the floor, coming from the
 * same openings and the same sun the floor was rendered with (each config's apertures, mirroring its Blender
 * scripts), scaled with the table's circle as the floor is, so each lands on its pool. Looking down from so high,
 * the camera only ever sees their last stretch to the floor, so they fade just at the floor; motes drift and glint in
 * them, and in the enclave leaves fall through the clearing.
 */

export interface Placed {
  kind: string;
  x: number;
  z: number;
  /** a point it turns toward, or none (faces -z, as built) */
  face?: { x: number; z: number };
  /** a light it carries: its height, and the radius of its pool on the floor (uSpots kind 2) */
  light?: { y: number; pool: number };
  /** only a pool on the floor, no light (uSpots kind 3) */
  pool?: number;
}

/** An opening the sun comes through, in Blender coordinates (x across, y up the table, z up; arenas/kit.py): a span
 *  across y at wall x, from height z0 to z1, the sun travelling along `sun` through it. */
export interface Aperture {
  x: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
  sun: THREE.Vector3;
  tint: THREE.Color;
  /** how strong its beam is, and how many of the motes it gets (1 if not given) */
  weight?: number;
}

export interface ArenaConfig {
  name: string;
  glb: string;
  kinds: string[];
  placements(mats: THREE.Vector4[]): Placed[];
  apertures: Aperture[];
  /** the y (Blender) of the medallion's centre, the table circle's: the floor and the beams scale about it */
  centreY: number;
  /** the props' lights: colour, strength, and how much they flicker (a brazier's fire, a lantern's steadier flame) */
  propLight: { color: string; intensity: number; flicker: number };
  beamStrength: number;
  /** how tightly each beam gathers to a bright core across its width (0: soft-edged sheets of light, as wide as the
   *  opening; 1: a narrow shaft with a glowing core) */
  beamCore?: number;
  /** how dark a prop in full shade goes (its colour times this; 0.42 if not given), and the shade's tint */
  propShade?: { floor: number; tint?: string };
  /** motes in the beams (how many, at full particles) */
  motes: number;
  /** leaves falling through the scene (how many, at full particles) */
  leaves: number;
  /** cloud shadows drifting over the table on the wind (clouds.ts): the map's scale, the wind, the shadows' depth */
  clouds?: CloudOptions;
  /** an open sky for the props to reflect (the noon sun in it), so their gold and steel shine as metal: its strength */
  sky?: number;
  /**
   * The floor's lightmap (as rendered in Blender, the floor's extent w x h about its centre) to shade the props by:
   * a prop standing in a wall's shadow is darkened to match (the stage's sun, unlike Blender's, has no walls to
   * cast from)
   */
  shadeFrom?: { src: string; w: number; h: number };
}

/**
 * An open sky at noon, for metal to reflect: blue overhead, paler and warmer toward the horizon, the sunlit ground
 * below, and the sun high in it, a little from the far left. Pre-filtered once (PMREM) for every roughness.
 */
function noonSky(renderer: THREE.WebGLRenderer): THREE.Texture {
  const scene = new THREE.Scene();
  const sun = new THREE.Vector3(-0.25, 1.0, -0.18).normalize();
  const dome = new THREE.Mesh(new THREE.SphereGeometry(50, 48, 24), new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: { uSun: { value: sun } },
    vertexShader: /* glsl */ `varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSun; varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec3 zenith = vec3(0.32, 0.5, 0.95), horizon = vec3(1.0, 0.9, 0.74), ground = vec3(0.55, 0.42, 0.26);
        vec3 col = d.y > 0.0 ? mix(horizon, zenith, pow(d.y, 0.6)) : mix(horizon * 0.8, ground, pow(-d.y, 0.5));
        float s = max(dot(d, uSun), 0.0);
        col += vec3(1.0, 0.92, 0.75) * (pow(s, 900.0) * 60.0 + pow(s, 40.0) * 1.2);
        gl_FragColor = vec4(col, 1.0);
      }`,
  }));
  scene.add(dome);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(scene, 0.02).texture;
  pmrem.dispose();
  dome.geometry.dispose();
  (dome.material as THREE.Material).dispose();
  return env;
}

/** Where props go round the mats: the box they cover, its centre, and the corners 7 out diagonally. */
export function matBox(mats: THREE.Vector4[]) {
  const minX = Math.min(...mats.map((m) => m.x)), maxX = Math.max(...mats.map((m) => m.z));
  const minZ = Math.min(...mats.map((m) => m.y)), maxZ = Math.max(...mats.map((m) => m.w));
  return { minX, maxX, minZ, maxZ, centre: { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 } };
}
const CORNER = 7;

// ---- the Orzhov basilica --------------------------------------------------------------------------------------------

/** church.py's windows (both walls, three lights each between the mullions) and its two suns */
function orzhovApertures(): Aperture[] {
  const out: Aperture[] = [];
  const width = 9.5, third = width / 3, sill = 9, rect = 17;
  for (const side of [-1, 1]) {
    const sun = new THREE.Vector3(-side * 110, -48, -62);
    const tint = side < 0 ? new THREE.Color(1.0, 0.78, 0.42) : new THREE.Color(0.7, 0.55, 1.0);
    for (const wy of [-27, -9, 9, 27]) {
      for (let j = -1; j <= 1; j++) {
        const yc = 2.35 + wy + j * third;
        out.push({ x: side * 58, y0: yc - third / 2 + 0.2, y1: yc + third / 2 - 0.2, z0: sill + 1.5, z1: sill + rect + 3, sun, tint });
      }
    }
  }
  return out;
}

export const ORZHOV: ArenaConfig = {
  name: 'orzhov',
  glb: '/arena/orzhov/props.glb',
  kinds: ['Pillar', 'Pew', 'Statue', 'Brazier', 'Candelabrum'],
  // pillars 7 out from the far corners (clear of the library and graveyard piles by the corners) and a statue
  // outward of each facing the table; a brazier at every corner; a candelabrum off each side; pews beyond, facing
  // the altar
  placements(mats) {
    if (!mats.length) return [];
    const b = matBox(mats);
    const out: Placed[] = [];
    for (const [sx, x] of [[-1, b.minX - CORNER], [1, b.maxX + CORNER]] as const) {
      for (const z of [b.minZ - CORNER, b.maxZ + CORNER]) {
        out.push({ kind: 'Brazier', x: x - sx * 6.5, z, light: { y: 4.6, pool: 6.5 } });
        if (z > b.centre.z) continue;
        out.push({ kind: 'Pillar', x, z, face: b.centre });
        out.push({ kind: 'Statue', x: x + sx * 6.5, z, face: b.centre });
      }
      out.push({ kind: 'Candelabrum', x: x - sx * 2, z: b.centre.z, face: b.centre, pool: 3.5 });
      for (let z = b.minZ - 2; z < b.maxZ + 2; z += 3.6) out.push({ kind: 'Pew', x: x + sx * 11, z });
    }
    return out;
  },
  apertures: orzhovApertures(),
  centreY: 2.35,
  propLight: { color: '#ff8a3a', intensity: 60, flicker: 1 },
  beamStrength: 0.062,
  motes: 900,
  leaves: 0,
};

// ---- the Selesnya enclave -----------------------------------------------------------------------------------------

/** grove.py's gaps between the trunks on the left (y from the centre, width), up to GAP_TOP, and its low sun */
function selesnyaApertures(): Aperture[] {
  const sun = new THREE.Vector3(110, -40, -44);
  const tint = new THREE.Color(1.0, 0.86, 0.5);
  // the two middle gaps' shafts cross the medallion: they are the clearing's beams; the outer two only glow
  return ([[-30, 8, 0.3], [-11, 9, 1], [8, 8.5, 1], [27, 9, 0.3]] as const).map(([gy, gw, weight]) => ({
    x: -60, y0: 2.35 + gy - gw / 2 + 0.4, y1: 2.35 + gy + gw / 2 - 0.4, z0: 1.5, z1: 30, sun, tint, weight,
  }));
}

export const SELESNYA: ArenaConfig = {
  name: 'selesnya',
  glb: '/arena/selesnya/props.glb',
  kinds: ['Tree', 'Bench', 'Statue', 'Lantern', 'Fern', 'Bush', 'Mushrooms', 'Boulder'],
  // an ancient tree 7 out from each far corner and a dryad's statue outward of it facing the table; a stone lantern
  // at every corner, a bush beside the near ones; down each side a fern, mossy boulders and mushrooms at their
  // feet; benches of living wood beyond the sides, facing in
  placements(mats) {
    if (!mats.length) return [];
    const b = matBox(mats);
    const out: Placed[] = [];
    for (const [sx, x] of [[-1, b.minX - CORNER], [1, b.maxX + CORNER]] as const) {
      for (const z of [b.minZ - CORNER, b.maxZ + CORNER]) {
        out.push({ kind: 'Lantern', x: x - sx * 6.5, z, light: { y: 4.3, pool: 5.5 } });
        if (z > b.centre.z) {
          out.push({ kind: 'Bush', x, z, face: b.centre });
          continue;
        }
        out.push({ kind: 'Tree', x, z, face: b.centre });
        out.push({ kind: 'Statue', x: x + sx * 6.5, z, face: b.centre });
      }
      out.push({ kind: 'Fern', x: x - sx * 2, z: b.centre.z });
      for (const dz of [-9, 9]) out.push({ kind: 'Boulder', x: x + sx * 1.5, z: b.centre.z + dz, face: b.centre });
      for (const dz of [-4.5, 5]) out.push({ kind: 'Mushrooms', x: x - sx * 1.2, z: b.centre.z + dz });
      for (let z = b.minZ; z < b.maxZ; z += 9) out.push({ kind: 'Bench', x: x + sx * 11, z, face: { x: b.centre.x, z } });
    }
    return out;
  },
  apertures: selesnyaApertures(),
  centreY: 2.35,
  propLight: { color: '#ffcf7a', intensity: 40, flicker: 0.4 },
  beamStrength: 0.3,
  beamCore: 1,
  propShade: { floor: 0.26, tint: '#a8c4a0' },
  motes: 1100,
  leaves: 70,
};

// ---- the Boros fortress -------------------------------------------------------------------------------------------

/** The right-hand wall's arches (fortress.py: inner face x 58, ARCH_YS, ARCH_W, ARCH_RECT) and the sun through them. */
function borosApertures(): Aperture[] {
  const sun = new THREE.Vector3(-95, -31, -30.6);
  const tint = new THREE.Color(1.0, 0.78, 0.5);
  return [-24, -4, 16].map((ay) => ({ x: 58, y0: 2.35 + ay - 2.85, y1: 2.35 + ay + 2.85, z0: 1.0, z1: 8.6, sun, tint }));
}

export const BOROS: ArenaConfig = {
  name: 'boros',
  glb: '/arena/boros/props.glb',
  kinds: ['Statue', 'Brazier', 'WeaponRack', 'Dummy', 'Target', 'Barrels', 'Crates', 'Banner'],
  // a winged knight 7 out from each far corner and a Legion banner outward of it, both facing the table; a brazier
  // at every corner; barrels and crates by the near ones (low: nothing tall rises toward the camera); down each side
  // a weapon rack, targets and dummies; more dummies beyond, in the yards, facing in (lookdev.py mirrors this)
  placements(mats) {
    if (!mats.length) return [];
    const b = matBox(mats);
    const out: Placed[] = [];
    const at = (x: number, z: number) => ({ x, z });
    for (const [sx, x] of [[-1, b.minX - CORNER], [1, b.maxX + CORNER]] as const) {
      for (const z of [b.minZ - CORNER, b.maxZ + CORNER]) {
        out.push({ kind: 'Brazier', x: x - sx * 6.5, z, light: { y: 3.6, pool: 6 } });
        if (z > b.centre.z) {
          out.push({ kind: 'Barrels', x, z, face: b.centre });
          out.push({ kind: 'Crates', x: x + sx * 3.2, z: z - 2.5, face: b.centre });
          continue;
        }
        out.push({ kind: 'Statue', x, z, face: b.centre });
        out.push({ kind: 'Banner', x: x + sx * 6.5, z, face: b.centre });
      }
      out.push({ kind: 'WeaponRack', x: x - sx * 2.5, z: b.centre.z, face: b.centre });
      for (const dz of [-8.5, 8.5]) out.push({ kind: 'Dummy', x: x - sx * 0.5, z: b.centre.z + dz, face: b.centre });
      for (const dz of [-4.2, 4.6]) out.push({ kind: 'Target', x: x - sx * 1.5, z: b.centre.z + dz, face: b.centre });
      for (let z = b.minZ; z < b.maxZ; z += 8) out.push({ kind: 'Dummy', x: x + sx * 11, z, face: at(b.centre.x, z) });
    }
    return out;
  },
  // the low afternoon sun slanting through the right-hand wall's three arches into its shadow (fortress.py ARCH_YS)
  apertures: borosApertures(),
  // a few clouds, twenty to thirty across, crossing the table in under a minute; their shadows light, as on a bright day
  clouds: { tile: 120, speed: 2.2, depth: 0.26, threshold: 0.6, wind: new THREE.Vector2(1, 0.35) },
  sky: 0.42,
  shadeFrom: { src: '/arena/boros/light.webp', w: 116, h: 104 },
  centreY: 2.35,
  propLight: { color: '#ff8a3a', intensity: 55, flicker: 1 },
  beamStrength: 0.14,
  motes: 500,
  leaves: 0,
};

// ---- the set ------------------------------------------------------------------------------------------------------

export class ArenaSet {
  private readonly group = new THREE.Group();
  private templates: Map<string, THREE.Object3D> | null = null;
  private loading: Promise<void> | null = null;
  private active = false;
  private mats: THREE.Vector4[] = [];
  private readonly lights: THREE.PointLight[] = [];
  /** the lightmap's pixels (shadeFrom), and the materials made darker for props standing in shade */
  private shadeMap: { data: Uint8ClampedArray; w: number; h: number; lit: number } | null = null;
  private readonly shadedMats: THREE.Material[] = [];
  private time = 0;
  private readonly air: THREE.Object3D[] = [];
  private readonly lightUniforms = { uTime: { value: 0 }, uScale: { value: 800 }, uK: { value: 1 } };
  private clouds: Clouds | null = null;

  constructor(private readonly stage: Stage, private readonly cfg: ArenaConfig) {
    this.group.name = cfg.name;
    this.group.visible = false;
    stage.scene.add(this.group);
    stage.onTick((dt) => this.tick(dt));
  }

  setActive(on: boolean): void {
    this.active = on;
    this.group.visible = on;
    if (on) void this.load().then(() => this.layout());
    // the clouds' sheet lives in the set's group, so it shows and hides with it
    if (on && this.cfg.clouds && !this.clouds) {
      this.clouds = new Clouds(this.cfg.clouds);
      this.group.add(this.clouds.sheet);
    }
  }

  setMats(mats: THREE.Vector4[]): void {
    this.mats = mats.map((m) => m.clone());
    if (this.active && this.templates) this.layout();
  }

  private load(): Promise<void> {
    if (this.loading) return this.loading;
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    this.loading = loader.loadAsync(this.cfg.glb).then((gltf) => {
      const t = new Map<string, THREE.Object3D>();
      // the open sky in every prop's material (its metal reflects it; the stone and wood take its light too)
      const sky = this.cfg.sky ? noonSky(this.stage.renderer) : null;
      gltf.scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh) {
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
            const sm = m as THREE.MeshStandardMaterial;
            if (sky && sm.isMeshStandardMaterial) {
              sm.envMap = sky;
              sm.envMapIntensity = this.cfg.sky!;
              sm.needsUpdate = true;
            }
            // coals, candle flames, a lantern's light: lit from within
            if (sm.emissive && sm.emissive.getHex() !== 0) sm.emissiveIntensity = 2.4;
          }
        }
      });
      for (const kind of this.cfg.kinds) {
        const node = gltf.scene.getObjectByName(kind);
        if (node) t.set(kind, node);
      }
      this.templates = t;
    }).then(() => this.loadShade()).catch((err) => {
      console.warn(`[${this.cfg.name}] props failed to load`, err);
      this.templates = new Map();
    });
    return this.loading;
  }

  /** Reads the lightmap's pixels (shadeFrom), and how bright its sunlit floor is (a high percentile). */
  private async loadShade(): Promise<void> {
    const sf = this.cfg.shadeFrom;
    if (!sf) return;
    try {
      const img = await new THREE.ImageLoader().loadAsync(sf.src);
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, c.width, c.height).data;
      const lums: number[] = [];
      for (let i = 0; i < data.length; i += 4 * 97) lums.push(data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11);
      lums.sort((a, b) => a - b);
      this.shadeMap = { data, w: c.width, h: c.height, lit: lums[Math.floor(lums.length * 0.9)] || 255 };
    } catch (err) {
      console.warn(`[${this.cfg.name}] lightmap for the props failed to load`, err);
    }
  }

  /** How much sun reaches a prop standing at game (x, z): 1 in full sun, toward 0 deep in a wall's shadow. */
  private sunAt(x: number, z: number): number {
    const m = this.shadeMap, sf = this.cfg.shadeFrom;
    if (!m || !sf) return 1;
    const circle = this.stage.tableCircle();
    const k = circle.r / 9;
    // the game's point to the Blender floor's (scaled about the medallion's centre, as the floor is), then its pixel
    const bx = (x - circle.x) / k, by = this.cfg.centreY - (z - circle.z) / k;
    const px = Math.round((bx / sf.w + 0.5) * (m.w - 1)), py = Math.round((0.5 - by / sf.h) * (m.h - 1));
    if (px < 0 || py < 0 || px >= m.w || py >= m.h) return 1;
    // a few pixels round its foot
    let sum = 0, n = 0;
    for (let dy = -3; dy <= 3; dy += 3) {
      for (let dx = -3; dx <= 3; dx += 3) {
        const qx = Math.min(m.w - 1, Math.max(0, px + dx)), qy = Math.min(m.h - 1, Math.max(0, py + dy));
        const i = (qy * m.w + qx) * 4;
        sum += m.data[i] * 0.3 + m.data[i + 1] * 0.59 + m.data[i + 2] * 0.11;
        n++;
      }
    }
    // the shade's own light (sky and bounce) is about two fifths of the sun's
    return THREE.MathUtils.clamp((sum / n / m.lit - 0.4) / 0.6, 0, 1);
  }

  /** Darkens a prop standing in shade: its own copies of its materials, their colour and sky dimmed. */
  private shade(ob: THREE.Object3D, sun: number): void {
    if (sun > 0.95) return;
    const floor = this.cfg.propShade?.floor ?? 0.42;
    const f = floor + (1 - floor) * sun;
    // the shade's own colour (in the woods, the canopy's green), less of it the more sun there is
    const tint = this.cfg.propShade?.tint ? new THREE.Color(1, 1, 1).lerp(new THREE.Color(this.cfg.propShade.tint), 1 - sun) : null;
    ob.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      // (in a wall's shadow, the sun casts none of its own)
      mesh.castShadow = sun > 0.35;
      const one = (m: THREE.Material) => {
        const sm = (m as THREE.MeshStandardMaterial).clone();
        if (sm.color) {
          sm.color.multiplyScalar(f);
          if (tint) sm.color.multiply(tint);
        }
        if (sm.envMapIntensity != null) sm.envMapIntensity *= f;
        this.shadedMats.push(sm);
        return sm;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(one) : one(mesh.material);
    });
  }

  private layout(): void {
    if (!this.templates) return;
    for (const m of this.shadedMats) m.dispose();
    this.shadedMats.length = 0;
    for (const c of [...this.group.children]) if (c !== this.clouds?.sheet) this.group.remove(c);
    this.lights.length = 0;
    const spots: THREE.Vector4[] = [];
    for (const p of this.cfg.placements(this.mats)) {
      const t = this.templates.get(p.kind);
      if (!t) continue;
      const ob = t.clone();
      ob.position.set(p.x, 0, p.z);
      if (p.face) ob.rotation.y = Math.atan2(-(p.face.x - p.x), -(p.face.z - p.z));
      this.shade(ob, this.sunAt(p.x, p.z));
      this.group.add(ob);
      if (p.light) {
        const l = new THREE.PointLight(this.cfg.propLight.color, this.cfg.propLight.intensity, 18, 2);
        l.position.set(p.x, p.light.y, p.z);
        this.group.add(l);
        this.lights.push(l);
        if (spots.length < 8) spots.push(new THREE.Vector4(p.x, p.z, p.light.pool, 2));
      } else if (p.pool && spots.length < 8) {
        spots.push(new THREE.Vector4(p.x, p.z, p.pool, 3));
      }
    }
    this.buildLight();
    const u = this.stage.lifeUniforms;
    const list = u.uSpots.value as THREE.Vector4[];
    spots.forEach((s, i) => list[i].copy(s));
    u.uSpotCount.value = spots.length;
    this.stage.wake();
  }

  /**
   * The beams, the motes in them and the falling leaves. Each opening casts a shaft: four sheets stacked through its
   * height, each running from the opening down along the sun to the floor, drawn additively and soft-edged so
   * together they read as a volume of lit air. The motes hang in the last stretch of the shafts (what the camera
   * sees), each drifting on its own slow loop; leaves fall and sway over the whole table. All animated in shaders.
   */
  private buildLight(): void {
    for (const o of this.air) {
      this.group.remove(o);
      const m = o as THREE.Mesh;
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.air.length = 0;
    const circle = this.stage.tableCircle();
    const k = circle.r / 9;
    this.lightUniforms.uK.value = k;
    const cy = this.cfg.centreY;
    // a Blender point to the game's world (y up), scaled about the medallion's centre as the floor is
    const toGame = (b: THREE.Vector3) => new THREE.Vector3(circle.x + k * b.x, k * b.z, circle.z - k * (b.y - cy));
    const pos: number[] = [], uv: number[] = [], col: number[] = [];
    for (const a of this.cfg.apertures) {
      for (let s = 0; s < 4; s++) {
        const z = a.z0 + (a.z1 - a.z0) * (s / 3);
        const t = z / -a.sun.z;
        const A = new THREE.Vector3(a.x, a.y0, z), B = new THREE.Vector3(a.x, a.y1, z);
        const A2 = A.clone().addScaledVector(a.sun, t), B2 = B.clone().addScaledVector(a.sun, t);
        [toGame(A), toGame(B), toGame(B2), toGame(A), toGame(B2), toGame(A2)].forEach((q) => pos.push(q.x, q.y, q.z));
        uv.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
        const w = a.weight ?? 1;
        for (let n = 0; n < 6; n++) col.push(a.tint.r * w, a.tint.g * w, a.tint.b * w);
      }
    }
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    bg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    bg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const beams = new THREE.Mesh(bg, new THREE.ShaderMaterial({
      uniforms: { ...this.lightUniforms, uStrength: { value: this.cfg.beamStrength }, uCore: { value: this.cfg.beamCore ?? 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        attribute vec3 color; varying vec2 vUv; varying vec3 vColor; varying vec3 vWorld;
        void main() {
          vUv = uv; vColor = color;
          vec4 w = modelMatrix * vec4(position, 1.0);
          vWorld = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime; uniform float uK; uniform float uStrength; uniform float uCore;
        varying vec2 vUv; varying vec3 vColor; varying vec3 vWorld;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float noise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y); }
        void main() {
          float soft = smoothstep(0.0, 0.35, vUv.x) * smoothstep(1.0, 0.65, vUv.x);
          // a shaft: a narrow glowing core in a faint halo
          float c = 4.0 * vUv.x * (1.0 - vUv.x);
          float across = mix(soft, pow(c, 6.0) + 0.12 * c, uCore);
          float along = smoothstep(0.0, 0.2, vUv.y);
          // fades only right at the floor, so the light rises off its pools as a haze
          float height = smoothstep(0.15 * uK, 2.5 * uK, vWorld.y);
          // a shaft is brightest in its last stretch to the floor, thinning out higher up (there it passes close by
          // the camera, and would veil the table)
          height *= mix(1.0, smoothstep(24.0 * uK, 7.0 * uK, vWorld.y), uCore);
          float shimmer = 0.7 + 0.3 * noise(vec2(vUv.x * 3.0, vUv.y * 6.0 - uTime * 0.08)) * (0.8 + 0.2 * sin(uTime * 0.7));
          gl_FragColor = vec4(vColor * uStrength * across * along * height * shimmer, 1.0);
        }`,
    }));
    beams.frustumCulled = false;
    beams.renderOrder = 9;
    this.add(beams);

    const level = settings.particles;
    if (level === 'off') return;
    const share = level === 'reduced' ? 0.45 : 1;
    // motes in the shafts
    const n = Math.round(this.cfg.motes * share);
    if (n > 0) {
      const dpos: number[] = [], dseed: number[] = [], dcol: number[] = [];
      // each mote to an opening in proportion to its weight (the main beams get most of them)
      const ws = this.cfg.apertures.map((a) => a.weight ?? 1);
      const total = ws.reduce((x, y) => x + y, 0);
      for (let i = 0; i < n; i++) {
        let r = Math.random() * total, j = 0;
        while (j < ws.length - 1 && r > ws[j]) r -= ws[j++];
        const a = this.cfg.apertures[j];
        const z = a.z0 + Math.random() * (a.z1 - a.z0);
        // (in a shaft with a core, they gather toward its middle)
        const spread = 1 - 0.55 * (this.cfg.beamCore ?? 0);
        const y = (a.y0 + a.y1) / 2 + (Math.random() - 0.5) * spread * (a.y1 - a.y0);
        const t = (0.62 + Math.random() * 0.36) * (z / -a.sun.z);
        const g = toGame(new THREE.Vector3(a.x, y, z).addScaledVector(a.sun, t));
        dpos.push(g.x, g.y, g.z);
        dseed.push(Math.random() * 100, 0.4 + Math.random() * 0.8, Math.random());
        const c = a.tint.clone().lerp(new THREE.Color(1, 1, 1), 0.55);
        dcol.push(c.r, c.g, c.b);
      }
      const dg = new THREE.BufferGeometry();
      dg.setAttribute('position', new THREE.Float32BufferAttribute(dpos, 3));
      dg.setAttribute('seed', new THREE.Float32BufferAttribute(dseed, 3));
      dg.setAttribute('color', new THREE.Float32BufferAttribute(dcol, 3));
      const motes = new THREE.Points(dg, new THREE.ShaderMaterial({
        uniforms: this.lightUniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: /* glsl */ `
          uniform float uTime; uniform float uScale; uniform float uK;
          attribute vec3 seed; attribute vec3 color; varying vec3 vColor; varying float vAlpha;
          void main() {
            float t = uTime * 0.12 * seed.y + seed.x;
            vec3 p = position + uK * vec3(sin(t) * 0.9 + sin(t * 2.3) * 0.3, sin(t * 0.7 + 1.3) * 0.6, cos(t * 0.9) * 0.9);
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            gl_PointSize = (0.09 + 0.1 * seed.z) * uK * uScale / -mv.z;
            vAlpha = (0.55 + 0.45 * sin(uTime * (0.8 + seed.y) + seed.x * 3.0)) * smoothstep(0.2 * uK, 1.5 * uK, p.y);
            vColor = color;
          }`,
        fragmentShader: /* glsl */ `
          varying vec3 vColor; varying float vAlpha;
          void main() {
            float r = length(gl_PointCoord - 0.5);
            float a = smoothstep(0.5, 0.0, r);
            gl_FragColor = vec4(vColor * a * a * vAlpha * 0.9, 1.0);
          }`,
      }));
      motes.frustumCulled = false;
      motes.renderOrder = 10;
      this.add(motes);
    }
    // leaves falling through the clearing, turning as they sway down, over and over (a looping fall per leaf)
    const nl = Math.round(this.cfg.leaves * share);
    if (nl > 0) {
      const lpos: number[] = [], lseed: number[] = [], lcol: number[] = [];
      const greens = [new THREE.Color(0.42, 0.62, 0.16), new THREE.Color(0.62, 0.7, 0.2), new THREE.Color(0.78, 0.62, 0.18), new THREE.Color(0.3, 0.5, 0.12)];
      for (let i = 0; i < nl; i++) {
        lpos.push(circle.x + (Math.random() - 0.5) * 90 * k, 0, circle.z + (Math.random() - 0.5) * 60 * k);
        lseed.push(Math.random() * 100, 0.6 + Math.random() * 0.8, Math.random());
        const c = greens[i % greens.length];
        lcol.push(c.r, c.g, c.b);
      }
      const lg = new THREE.BufferGeometry();
      lg.setAttribute('position', new THREE.Float32BufferAttribute(lpos, 3));
      lg.setAttribute('seed', new THREE.Float32BufferAttribute(lseed, 3));
      lg.setAttribute('color', new THREE.Float32BufferAttribute(lcol, 3));
      const leaves = new THREE.Points(lg, new THREE.ShaderMaterial({
        uniforms: this.lightUniforms,
        transparent: true,
        depthWrite: false,
        vertexShader: /* glsl */ `
          uniform float uTime; uniform float uScale; uniform float uK;
          attribute vec3 seed; attribute vec3 color; varying vec3 vColor; varying float vAlpha; varying float vSpin;
          void main() {
            // each leaf's own cycle: it falls from 26 to the ground, swaying and turning, then lies there a while,
            // still, fading away, and a new one starts falling elsewhere above
            float fall = 26.0 * uK;
            float h = fract(uTime * 0.02 * seed.y + seed.x);
            float f = min(h / 0.68, 1.0);
            float landed = step(0.68, h);
            vec3 p = position;
            p.y = mix((1.0 - f) * fall, 0.06, landed);
            float sway = uTime * 0.9 * seed.y + seed.x * 7.0;
            // the sway eases out over the last of the fall, so it drifts to a stop and lies just where it touched down
            float ease = 1.0 - smoothstep(0.8, 1.0, f);
            p.x += sin(sway) * 1.6 * uK * ease + f * 6.0 * uK;
            p.z += cos(sway * 0.7) * 0.8 * uK * ease;
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_Position = projectionMatrix * mv;
            gl_PointSize = (0.9 + 0.5 * seed.z) * uK * uScale / -mv.z;
            vSpin = mix(sway * 0.8, seed.x * 13.0, landed);
            // in at the top; on the ground, fading away
            vAlpha = smoothstep(0.0, 0.06, h) * mix(1.0, smoothstep(1.0, 0.78, h), landed);
            vColor = color;
          }`,
        fragmentShader: /* glsl */ `
          varying vec3 vColor; varying float vAlpha; varying float vSpin;
          void main() {
            vec2 q = gl_PointCoord - 0.5;
            float c = cos(vSpin), s = sin(vSpin);
            q = vec2(c * q.x - s * q.y, s * q.x + c * q.y);
            // a leaf: a pointed oval with a paler midrib, tipping as it turns (squashed across)
            float w = 0.2 * (0.55 + 0.45 * abs(sin(vSpin * 1.3)));
            float d = (q.x * q.x) / (w * w) + (q.y * q.y) / 0.19;
            if (d > 1.0) discard;
            vec3 col = vColor * (0.8 + 0.4 * (1.0 - d));
            col = mix(col, vColor * 1.35, smoothstep(0.03, 0.0, abs(q.x)) * 0.6);
            gl_FragColor = vec4(col, vAlpha * 0.95);
          }`,
      }));
      leaves.frustumCulled = false;
      leaves.renderOrder = 11;
      this.add(leaves);
    }
  }

  private add(o: THREE.Object3D): void {
    this.group.add(o);
    this.air.push(o);
  }

  private tick(dt: number): void {
    if (!this.active) return;
    this.time += dt;
    this.lightUniforms.uTime.value = this.time;
    this.lightUniforms.uScale.value = this.stage.sceneBufferHeight() / (2 * Math.tan(THREE.MathUtils.degToRad(this.stage.camera.fov / 2)));
    this.clouds?.tick(this.time);
    const f = this.cfg.propLight.flicker, base = this.cfg.propLight.intensity;
    this.lights.forEach((l, i) => {
      l.intensity = base * (1 - 0.18 * f + 0.1 * f * Math.sin(this.time * 7.3 + i * 1.9) + 0.08 * f * Math.sin(this.time * 13.1 + i * 3.1));
    });
  }
}
