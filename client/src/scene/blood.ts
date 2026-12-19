import * as THREE from 'three';
import { settings } from '../settings';
import type { Stage } from './stage';

/**
 * Blood flung off a player who's been hit: drops arc out from behind their badge and spatter on the table, where each
 * leaves a wet splat that dries and shrinks away.
 *
 * All of it is worked out on the GPU from what each drop was thrown with (a place, a velocity, a moment): two instanced
 * quads, drops and splats, nothing to update from here while they play, and nothing drawn when there's none about.
 * It holds the table at the full frame rate only while drops are in the air or a splat is spreading.
 */

/** the most of each on the table at once (the oldest give way) */
const MAX = 192;
const GRAVITY = 22;
/** how high off the table drops set off */
const START_Y = 0.6;
/** seconds a splat stays */
const LIFE = 7.5;
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');

const r = (a: number, b: number) => a + Math.random() * (b - a);

const NOISE = /* glsl */ `
  float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }`;

/** a quad per instance, with these per-instance vec4s */
function instanced(names: string[]): { geo: THREE.InstancedBufferGeometry; data: Record<string, THREE.InstancedBufferAttribute> } {
  const quad = new THREE.PlaneGeometry(2, 2);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = quad.index;
  geo.setAttribute('position', quad.attributes.position);
  const data: Record<string, THREE.InstancedBufferAttribute> = {};
  for (const n of names) {
    // born long ago: nothing to see until it's thrown
    data[n] = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4).fill(-1e3), 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute(n, data[n]);
  }
  geo.instanceCount = MAX;
  return { geo, data };
}

export class Blood {
  private readonly clock = { value: 0 };
  private readonly drops = instanced(['aFrom', 'aVel']);
  private readonly splats = instanced(['aPlace', 'aWhen']);
  private readonly meshes: THREE.Mesh[];
  private cursor = 0;
  private warm = false;
  /** until when (this clock) drops fly or splats spread, and until when anything shows */
  private movingUntil = 0;
  private liveUntil = 0;

  constructor(stage: Stage) {
    const drop = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uTime: this.clock },
      vertexShader: /* glsl */ `
        attribute vec4 aFrom; // where it sets off, and its size
        attribute vec4 aVel;  // how it's thrown, and when
        uniform float uTime;
        varying vec2 vP;
        void main() {
          vP = position.xy;
          float t = uTime - aVel.w;
          vec3 p = aFrom.xyz + aVel.xyz * t; p.y -= ${(GRAVITY / 2).toFixed(1)} * t * t;
          if (t < 0.0 || p.y < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          // facing the camera, drawn out along the way it's going
          vec4 mv = viewMatrix * vec4(p, 1.0);
          vec2 v = (viewMatrix * vec4(aVel.x, aVel.y - ${GRAVITY.toFixed(1)} * t, aVel.z, 0.0)).xy;
          float speed = length(v);
          vec2 along = speed > 0.01 ? v / speed : vec2(0.0, 1.0);
          float s = aFrom.w;
          mv.xy += along * position.y * s * (1.0 + min(speed * 0.09, 1.8)) + vec2(along.y, -along.x) * position.x * s;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vP;
        void main() {
          // a teardrop: round at the front, drawn to a point behind
          float w = vP.y > 0.0 ? 1.0 : 1.0 + vP.y * 0.85;
          float d = length(vec2(vP.x / max(w, 0.05), vP.y));
          float a = smoothstep(1.0, 0.8, d);
          vec3 col = mix(vec3(0.3, 0.004, 0.008), vec3(0.09, 0.0, 0.003), d);
          col += vec3(0.75, 0.35, 0.32) * smoothstep(0.32, 0.0, length(vP - vec2(-0.25, 0.35)));
          gl_FragColor = vec4(col, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const splat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      // a hair above the table, under everything that lies on it
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
      uniforms: { uTime: this.clock },
      vertexShader: /* glsl */ `
        attribute vec4 aPlace; // x, z, which way it was flying, size
        attribute vec4 aWhen;  // when it lands, how long it stays, seed, how drawn out
        uniform float uTime;
        varying vec2 vP; varying float vAge; varying float vSeed; varying float vLong;
        void main() {
          float t = uTime - aWhen.x;
          vAge = t / aWhen.y; vSeed = aWhen.z; vLong = aWhen.w;
          if (t < 0.0 || vAge >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          vP = position.xy;
          // slaps down and spreads at once
          float s = aPlace.w * mix(0.35, 1.0, 1.0 - exp(-t * 16.0));
          vec2 q = vec2(position.x * s, position.y * s * vLong);
          float c = cos(aPlace.z), n = sin(aPlace.z);
          vec2 xz = vec2(-c * q.x + n * q.y, n * q.x + c * q.y); // (x turned over, so the quad faces up)
          gl_Position = projectionMatrix * viewMatrix * vec4(aPlace.x + xz.x, 0.02, aPlace.y + xz.y, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vP; varying float vAge; varying float vSeed; varying float vLong;
        ${NOISE}
        // how thick it lies at p: the pool, lobed round its edge, runs out of it, and flecks thrown ahead of it
        float thick(vec2 p) {
          float a = atan(p.y, p.x), d = length(p);
          vec2 ring = vec2(cos(a), sin(a));
          // rounded lobes, and a few runs thrown out ahead, each swelling to a bead at its end
          float ragged = noise(ring * 1.7 + vSeed) * 0.24 + noise(ring * 4.2 + vSeed * 1.7) * 0.11;
          float h = (0.33 + ragged) - d;
          for (int i = 0; i < 4; i++) {
            float k = float(i) + vSeed * 1.3;
            float ra = 1.5708 + (hash(vec2(k, 5.9)) - 0.5) * 3.6;
            vec2 way = vec2(cos(ra), sin(ra));
            float reach = 0.58 + 0.3 * hash(vec2(k, 9.1));
            float along = clamp(dot(p, way), 0.0, reach), u = along / reach;
            float w = 0.015 + 0.075 * (1.0 - smoothstep(0.35, 0.85, u)) + 0.04 * smoothstep(0.8, 1.0, u);
            h = max(h, w - length(p - way * along));
          }
          for (int i = 0; i < 5; i++) {
            float k = float(i) + vSeed;
            float fa = 1.5708 + (hash(vec2(k, 3.1)) - 0.5) * 2.6;
            vec2 at = vec2(cos(fa), sin(fa)) * (0.62 + 0.28 * hash(vec2(k, 7.7)));
            h = max(h, 0.03 + 0.06 * hash(vec2(k, 1.3)) - length(p - at));
          }
          return h;
        }
        void main() {
          // it dries inward from the edge at the end, rather than just fading
          float dry = smoothstep(0.55, 1.0, vAge);
          float h = thick(vP) - dry * 0.3;
          float a = smoothstep(0.0, 0.035, h);
          if (a <= 0.003) discard;
          // wet: the rim rounds off and catches the light
          vec2 e = vec2(0.03, 0.0);
          float lift = smoothstep(0.0, 0.16, h);
          vec2 g = vec2(smoothstep(0.0, 0.16, thick(vP + e.xy) - dry * 0.3) - lift, smoothstep(0.0, 0.16, thick(vP + e.yx) - dry * 0.3) - lift);
          float wet = 1.0 - smoothstep(0.05, 0.6, vAge);
          float glint = pow(clamp(dot(normalize(vec3(-g * 5.0, 1.0)), normalize(vec3(-0.45, 0.5, 0.75))), 0.0, 1.0), 26.0);
          vec3 col = mix(vec3(0.2, 0.004, 0.008), vec3(0.085, 0.001, 0.004), lift);
          col = mix(col, vec3(0.03, 0.004, 0.004), smoothstep(0.1, 0.8, vAge));
          col += vec3(0.6, 0.3, 0.28) * glint * wet * lift * 0.55;
          gl_FragColor = vec4(col, a * (0.92 - 0.3 * dry) * (1.0 - smoothstep(0.92, 1.0, vAge)));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.meshes = [new THREE.Mesh(this.splats.geo, splat), new THREE.Mesh(this.drops.geo, drop)];
    this.meshes.forEach((m, i) => {
      // the shader places them: the CPU has no bounds to cull by
      m.frustumCulled = false;
      m.renderOrder = i === 0 ? 1 : 13;
      stage.scene.add(m);
    });
    // shown until they've been drawn once (with nothing in them), so the shaders are made then and not at the first blow
    this.meshes[1].onAfterRender = () => { this.warm = true; };
    stage.onTick((dt) => this.tick(dt));
    stage.onBusy(() => this.clock.value < this.movingUntil);
  }

  /** Throw a drop from `from` to each of these places on the table; each with the size of splat it leaves. */
  fling(from: THREE.Vector3, at: { x: number; z: number; size: number }[]): void {
    if (settings.particles === 'off' || !at.length) return;
    const now = this.clock.value;
    const { aFrom, aVel } = this.drops.data;
    const { aPlace, aWhen } = this.splats.data;
    at.forEach((to, k) => {
      if (settings.particles === 'reduced' && k % 2) return;
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % MAX;
      const dx = to.x - from.x, dz = to.z - from.z;
      const far = Math.hypot(dx, dz);
      const still = REDUCED_MOTION.matches;
      const wait = still ? 0 : r(0, 0.07);
      const t = still ? 0 : THREE.MathUtils.clamp(0.22 + far * 0.035 + r(-0.05, 0.08), 0.2, 0.75);
      if (!still) {
        // thrown so it comes down exactly there
        aFrom.setXYZW(i, from.x, START_Y, from.z, 0.07 + to.size * 0.13);
        aVel.setXYZW(i, dx / t, (GRAVITY / 2) * t - START_Y / t, dz / t, now + wait);
      }
      aPlace.setXYZW(i, to.x, to.z, Math.atan2(dx, dz), to.size);
      aWhen.setXYZW(i, now + wait + t, LIFE * r(0.8, 1), r(0, 90), r(1.05, 1.5));
      this.movingUntil = Math.max(this.movingUntil, now + wait + t + 0.25);
      this.liveUntil = Math.max(this.liveUntil, now + wait + t + LIFE);
    });
    for (const a of [aFrom, aVel, aPlace, aWhen]) a.needsUpdate = true;
    for (const m of this.meshes) m.visible = true;
  }

  /** A new game: the table wiped clean. */
  clear(): void {
    for (const a of [this.drops.data.aVel, this.splats.data.aWhen]) {
      (a.array as Float32Array).fill(-1e3);
      a.needsUpdate = true;
    }
    this.clock.value = this.movingUntil = this.liveUntil = 0;
  }

  private tick(dt: number): void {
    const [splats, drops] = this.meshes;
    if (!this.warm || !splats.visible) return;
    this.clock.value += dt;
    drops.visible = this.clock.value < this.movingUntil;
    if (this.clock.value < this.liveUntil) return;
    splats.visible = false;
    // the clock starts over while there's nothing to time, so it never grows too big for the shader to be exact
    this.clear();
  }
}
