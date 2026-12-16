// The battlefield's environments: what the table floor is, how the players' mats (their card zones) are set apart
// on it, and what moves on it while nothing else does.
//   ritual: the painted arena of rune stone; mats bounded by cracks with lava beneath; embers rising (Stage).
//   selesnya: the Selesnya enclave, built and lit in Blender (arenas/selesnya): a flagstone plaza in a mossy forest
//           clearing, a tree of life inlaid in gold at its heart; low golden sunlight slanting in between the trunks,
//           with motes in it, and leaves falling; mats are drawn round by living vines; ancient trees, dryads'
//           statues, stone lanterns, ferns and benches round the mats (arenaSet.ts).
//   orzhov: the Orzhov basilica, built and lit in Blender (arenas/orzhov): black and white marble with a great gilded
//           medallion under the table, coloured light from the stained glass lying across it, beams of it in the air
//           with dust drifting in them; mats are crimson carpet runners; pillars, statues, braziers and pews round the
//           mats (arenaSet.ts).
//   boros: the Boros Legion's training fortress, built and lit in Blender (arenas/boros): a courtyard of sandstone
//           flagstones round a raised dais (a red band with gold shields, a gilded compass star, the Legion's sunburst and
//           fist), sandy drill yards in the corners, the low afternoon sun over the right-hand wall (its crenellated shadow across that side) and a few clouds' shadows drifting over the
//           field; mats are sparring rings inlaid in gold with a chalk line inside; winged knights,
//           braziers, banners, weapon racks, dummies and targets round the mats (arenaSet.ts).
//   shoals: shallow turquoise sea; mats are sandbars with water lapping and foaming at their shores, the sea
//           rippling, glinting and throwing caustics on the sand beneath; rock formations, seagrass beds and fish
//           swimming under the surface (ShoalsLife).
// Every environment's floor is one fragment shader over the same uniforms (Stage.buildTable), worked out from the
// mats' world boxes, so it fits any seat arrangement. uMatLost[i] (0..1) is mat i's defeat: the enclave's
// vine wilts once the brambles have dragged the board under (vines.ts), the basilica's carpet burns away, the tide covers a lost
// sandbar (a stand-in), and the ritual mat collapses into magma instead.

export type EnvId = 'ritual' | 'selesnya' | 'shoals' | 'orzhov' | 'boros';

export interface EnvInfo {
  id: EnvId;
  name: string;
  blurb: string;
  /** a picture for the chooser (client/public/env) */
  thumb: string;
  /** what's beyond the floor, and the fog it fades into */
  sky: string;
  /** the colour a lost player's cards dissolve in */
  fade: string;
}

export const ENVIRONMENTS: EnvInfo[] = [
  { id: 'ritual', name: 'Ritual Circle', blurb: 'Rune stone, lava and embers', thumb: '/env/ritual.jpg', sky: '#07060a', fade: '#ff7a2a' },
  { id: 'selesnya', name: 'Selesnya Enclave', blurb: 'Roots, moss and sunlight', thumb: '/env/selesnya.jpg', sky: '#141c0c', fade: '#b8e070' },
  { id: 'shoals', name: 'Shoals', blurb: 'Sandbars in a shallow sea', thumb: '/env/shoals.jpg', sky: '#0b3d63', fade: '#8fe6ff' },
  { id: 'orzhov', name: 'Orzhov Basilica', blurb: 'Marble, gold and stained glass', thumb: '/env/orzhov.jpg', sky: '#08070a', fade: '#ff8a3a' },
  { id: 'boros', name: 'Boros Fortress', blurb: 'Sandstone, steel and sunfire', thumb: '/env/boros.jpg', sky: '#140d08', fade: '#ff7a2a' },
];

/**
 * The basilica's floor texture (arenas/orzhov/render.py, rendered straight down): the world area it covers at the
 * table circle's usual radius (9), and where the medallion's centre (the table circle's) sits in it, up from its
 * bottom edge. The floor is scaled with the circle, as the ritual painting is.
 */
export const ORZHOV_FLOOR = { src: '/arena/orzhov/floor.webp', light: '/arena/orzhov/light.webp', w: 116, h: 104, v: 0.5226, ringR: 9 };

/** The enclave's floor and lightmap (arenas/selesnya/render.py), laid out as the basilica's are. */
export const SELESNYA_FLOOR = { src: '/arena/selesnya/floor.webp', light: '/arena/selesnya/light.webp', w: 116, h: 104, v: 0.5226, ringR: 9 };

/** The fortress's floor and lightmap (arenas/boros/render.py), laid out as the basilica's are. */
export const BOROS_FLOOR = { src: '/arena/boros/floor.webp', light: '/arena/boros/light.webp', gold: '/arena/boros/gold.webp', w: 116, h: 104, v: 0.5226, ringR: 9 };

/** A Blender arena's floor: where it is, or null for the painted and procedural ones. */
export function blenderFloor(id: EnvId): { src: string; light: string; gold?: string; detail?: string; detailSize?: number; w: number; h: number; v: number; ringR: number } | null {
  return id === 'orzhov' ? ORZHOV_FLOOR : id === 'selesnya' ? SELESNYA_FLOOR : id === 'boros' ? BOROS_FLOOR : null;
}

export function envInfo(id: EnvId): EnvInfo {
  return ENVIRONMENTS.find((e) => e.id === id) ?? ENVIRONMENTS[0];
}

/** Hashes and value noise, shared by the floor shaders. */
export const NOISE_GLSL = /* glsl */ `
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1,0)), u.x), mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), u.x), u.y);
  }
`;

/**
 * Places an environment marks out on the open ground around the mats (uSpots: x, z, radius, kind), chosen where the
 * camera sees them (envLife.ts). Shoals: 0 = a seagrass bed; the Blender arenas: 2 = a brazier's or lantern's warm pool,
 * 3 = a candelabrum's. spot() is how far a point is inside one of a kind (0..1, a ragged edge), gSpot which one.
 */
export const SPOT_GLSL = /* glsl */ `
  uniform vec4 uSpots[8];
  uniform int uSpotCount;
  int gSpot;
  float spot(vec2 p, float kind) {
    float c = 0.0;
    gSpot = 0;
    for (int i = 0; i < 8; i++) {
      if (i >= uSpotCount) break;
      vec4 s = uSpots[i];
      if (abs(s.w - kind) > 0.5) continue;
      vec2 q = p - s.xy;
      if (dot(q, q) > s.z * s.z * 1.8) continue;
      float d = length(q) / s.z + (noise(p * 0.6 + s.xy) - 0.5) * 0.45 + (noise(p * 2.1) - 0.5) * 0.12;
      float k = smoothstep(1.0, 0.65, d);
      if (k > c) { c = k; gSpot = i; }
    }
    return c;
  }
`;

/** Uniforms and helpers every floor shader starts with. */
const PRELUDE = /* glsl */ `
  uniform float uTime;
  uniform vec4 uMats[4];
  uniform int uMatCount;
  uniform vec3 uMatCols[20];
  uniform int uMatColN[4];
  uniform float uMatLost[4];
  uniform vec3 uCircle;
  uniform sampler2D uFloor;
  uniform vec4 uFloorRect;
  uniform float uHasFloor;
  uniform vec4 uHoles[4];
  uniform int uHoleCount;
  varying vec2 vUv; varying vec3 vWorld;
  ${NOISE_GLSL}
  ${SPOT_GLSL}
  // Low floor detail: fewer noise layers (the finest ones), no fine warp, no drifting crust
  #ifdef LOW_DETAIL
  #define FBM_OCTAVES 2
  #else
  #define FBM_OCTAVES 5
  #endif
  float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < FBM_OCTAVES; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; } return v; }
  float fbm3(vec2 p) { return noise(p) * 0.57 + noise(p * 2.03) * 0.29 + noise(p * 4.1) * 0.14; }
  float ring(float d, float r, float w) { return smoothstep(w, 0.0, abs(d - r)); }
  // how far round a box's edge (centre-relative q, half-size h) a point lies, 0..1, so colours share it evenly
  float perimeter(vec2 q, vec2 h) {
    float s;
    if (abs(q.x) / h.x >= abs(q.y) / h.y) s = q.x > 0.0 ? q.y + h.y : 2.0 * h.y + 2.0 * h.x + (h.y - q.y);
    else s = q.y > 0.0 ? 2.0 * h.y + (h.x - q.x) : 4.0 * h.y + 2.0 * h.x + (q.x + h.x);
    return s / (4.0 * (h.x + h.y));
  }
  float sdBox(vec2 p, vec4 b) { vec2 q = abs(p - (b.xy + b.zw) * 0.5) - (b.zw - b.xy) * 0.5; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0); }
  // A mat's outline as an organic shape: its box with rounded corners (radius r), the edge wandering by up to
  // \`amp\` (wander: a 0..1 field), but only where no other mat is close, so the narrow gaps between mats stay open.
  float matShape(vec2 p, vec2 pw, int i, float r, float amp, float wander) {
    vec4 b = uMats[i];
    float d = sdBox(pw, vec4(b.xy + r, b.zw - r)) - r;
    float other = 1e3;
    for (int j = 0; j < 4; j++) {
      if (j >= uMatCount) break;
      if (j != i) other = min(other, sdBox(p, uMats[j]));
    }
    return d - (wander - 0.35) * amp * smoothstep(1.5, 7.0, other);
  }
  // a lost player's mat: the floor isn't drawn inside a collapsed (ritual) pit
  void holes(vec2 p) {
    #ifdef FLOOR_HOLES
    for (int i = 0; i < 4; i++) {
      if (i >= uHoleCount) break;
      if (p.x > uHoles[i].x && p.x < uHoles[i].z && p.y > uHoles[i].y && p.y < uHoles[i].w) discard;
    }
    #endif
  }
  // the i-th colour of a mat's commander identity (k wraps), or a fallback when it has none
  vec3 identity(int owner, float k, vec3 fallback) {
    int nc = uMatColN[owner];
    if (nc == 0) return fallback;
    return uMatCols[owner * 5 + int(mod(floor(k * float(nc)), float(nc)))];
  }
`;

/** The ritual arena: the floor painting with lava cracks bounding the mats (the original table). */
function ritualMain(ringV: string): string {
  return /* glsl */ `
  void main() {
    vec2 p = vWorld.xz;
    holes(p);

    // the painted arena floor over the procedural stone, its ring on the table's circle; the painting
    // fades into darker stone past its edges so the arena never ends in a hard line. Worked out first:
    // where it covers fully, the stone beneath can't be seen and isn't computed
    float inside = 0.0;
    vec3 floorCol = vec3(0.0);
    if (uHasFloor > 0.5) {
      vec2 fuv = vec2(0.5 + (p.x - uFloorRect.x) / uFloorRect.z, ${ringV} - (p.y - uFloorRect.y) / uFloorRect.w);
      floorCol = texture2D(uFloor, clamp(fuv, 0.0, 1.0)).rgb;
      inside = smoothstep(0.0, 0.06, fuv.x) * smoothstep(1.0, 0.94, fuv.x) * smoothstep(0.0, 0.08, fuv.y) * smoothstep(1.0, 0.92, fuv.y);
    }
    vec3 stone;
    if (inside > 0.999) {
      stone = floorCol * 0.92;
    } else {
      float n = fbm(p * 0.09) * 0.6 + fbm(p * 0.6) * 0.4;
      float vn = fbm(p * 0.21 + 3.1); float veins = smoothstep(0.012, 0.0, abs(vn - 0.5)) * 0.55;
      stone = mix(vec3(0.035, 0.035, 0.05), vec3(0.11, 0.1, 0.13), n);
      stone += veins * vec3(0.16, 0.12, 0.06);

      // ritual circle at the table's centre line, slowly breathing
      vec2 c = (p - uCircle.xy) * (9.0 / uCircle.z);
      float d = length(c);
      float pulse = 0.65 + 0.35 * sin(uTime * 0.6);
      float glyph = ring(d, 9.0, 0.06) + ring(d, 8.4, 0.03) + ring(d, 3.2, 0.04);
      float spokes = smoothstep(0.03, 0.0, abs(sin(atan(c.y, c.x) * 6.0 + uTime * 0.05))) * step(3.2, d) * step(d, 8.4);
      stone += (glyph + spokes * 0.35) * vec3(0.35, 0.24, 0.85) * 0.45 * pulse;
      if (uHasFloor > 0.5) stone = mix(stone * 0.35, floorCol * 0.92, inside);
    }

    // player mats: slightly darker inset, bounded by cracks in the stone with lava flowing beneath.
    // Distances are measured from a gently warped point so the edges meander organically. The warp moves
    // a point at most ~1.06 units and a box's distance changes no faster than the point moves, while
    // nothing about an edge (crack, scorch, offshoots, glow) shows more than ~2.5 units out: so farther
    // than 3.6 from every edge only the inset darkening applies, and the rest is skipped
    float near = 1e3, mat0 = 0.0;
    for (int i = 0; i < 4; i++) {
      if (i >= uMatCount) break;
      float s0 = sdBox(p, uMats[i]);
      near = min(near, abs(s0));
      if (s0 < 0.0) mat0 = 1.0;
    }
    if (near > 3.6) {
      stone = mix(stone, stone * 0.82, mat0 * 0.5);
    } else {
    vec2 pw = p + (vec2(fbm(p * 0.33 + 11.0), fbm(p * 0.33 + 27.0)) - 0.5) * 1.1
                + (vec2(noise(p * 1.7), noise(p * 1.7 + 5.0)) - 0.5) * 0.3
    #ifndef LOW_DETAIL
                + (vec2(noise(p * 4.3 + 2.0), noise(p * 4.3 + 8.0)) - 0.5) * 0.1
    #endif
                ;
    float mat = 0.0, e = 1e3;
    int owner = 0;
    for (int i = 0; i < 4; i++) {
      if (i >= uMatCount) break;
      float s = sdBox(pw, uMats[i]);
      mat = max(mat, smoothstep(0.1, -0.1, s));
      if (abs(s) < e) { e = abs(s); owner = i; }
    }
    // the nearest mat's colours: one alone, or several blending as they drift around its edge
    vec3 tint = vec3(1.0, 0.3, 0.04);
    int nc = uMatColN[owner];
    if (nc > 0) {
      vec4 b = uMats[owner];
      vec2 q = p - (b.xy + b.zw) * 0.5, h = (b.zw - b.xy) * 0.5;
      float x = fract(perimeter(q, h) + uTime * 0.012) * float(nc);
      int k = int(floor(x));
      tint = mix(uMatCols[owner * 5 + k], uMatCols[owner * 5 + (k + 1) % nc], smoothstep(0.15, 0.85, fract(x)));
    }
    stone = mix(stone, stone * 0.82, mat * 0.5);

    // the crack: width wanders and nearly pinches shut in places; hairline offshoots branch off it
    float w = 0.045 + 0.13 * smoothstep(0.25, 0.8, noise(p * 0.45 + 3.0));
    float crack = smoothstep(w, w * 0.3, e);
    float ridge = 1.0 - abs(noise(pw * 2.2 + vec2(4.0, 9.0)) * 2.0 - 1.0);
    float branch = smoothstep(0.965 + e * 0.02, 0.99, ridge) * smoothstep(1.3, 0.1, e) * step(0.35, noise(p * 0.8 + 17.0));

    // molten flow: slow drifting heat with faster ripples, hottest at the crack's centre
    float t = uTime;
    float heat = fbm(pw * 0.9 + vec2(t * 0.22, -t * 0.15)) * 1.1 + noise(pw * 3.1 - vec2(t * 0.5, t * 0.35)) * 0.35 - 0.2;
    heat = clamp(heat * (0.85 + 0.15 * sin(t * 0.9 + p.x * 0.15 + p.y * 0.1)), 0.0, 1.0);
    vec3 lava = mix(tint * 0.35, tint * 1.25, smoothstep(0.15, 0.6, heat));
    lava = mix(lava, mix(tint * 1.2, vec3(1.6, 1.5, 1.3), 0.45), smoothstep(0.65, 0.95, heat));
    lava *= 0.65 + 0.55 * smoothstep(w, 0.0, e);
    // cooled crust drifts over stretches of the flow, leaving it dim and dark
    #ifdef LOW_DETAIL
    float crust = 0.0;
    #else
    float crust = smoothstep(0.5, 0.7, fbm(pw * 0.6 + vec2(-t * 0.05, t * 0.04) + 40.0));
    #endif
    lava = mix(lava, tint * 0.12 + 0.02, crust * 0.8);

    // scorched lip, then heat glowing out across the stone
    stone *= 1.0 - smoothstep(w + 0.35, w, e) * (1.0 - crack) * 0.45;
    stone += tint * 0.55 * exp(-max(e - w, 0.0) * 3.0) * (0.25 + 0.75 * heat) * (1.0 - crust * 0.7) * 0.35;
    // offshoots: dark fissures with only a faint ember line deep inside
    stone = mix(stone, mix(vec3(0.02, 0.01, 0.01), lava * 0.45, smoothstep(0.985, 1.0, ridge)), branch * (1.0 - crack));
    stone = mix(stone, lava, crack);
    }

    if (uHasFloor < 0.5) {
      // light pool + vignette (wider for a multiplayer table)
      vec2 lp = p - (uMatCount > 2 ? vec2(0.0) : vec2(-3.0, 2.0));
      float pool = exp(-dot(lp, lp) * (uMatCount > 2 ? 0.0009 : 0.0022));
      stone *= 0.55 + 0.9 * pool;
      stone += vec3(0.05, 0.03, 0.01) * pool;
    }
    gl_FragColor = vec4(stone, 1.0);
    #include <colorspace_fragment>
  }`;
}

/**
 * The shoals. Each mat is a sandbar (a warped box, larger than the mat, so its shore stays clear of the cards); the
 * sea deepens away from them from pale turquoise to blue, with reef and weed on the darker floor. Its surface is a
 * few wave trains whose slopes light it (sun glints, which bloom) and bend the view of the floor, with caustics
 * playing over the sand beneath. At every shore the water laps up and back, wetting the sand and leaving foam, with
 * a second line of foam drifting out. A lost sandbar sinks under the tide.
 */
const SHOALS_MAIN = /* glsl */ `
  // rock formations standing out of the water (x, z, waterline radius; ShoalsLife's meshes), and the fish
  // swimming beneath it (x, z, heading, length; a negative length is a ray)
  uniform vec4 uRocks[12];
  uniform int uRockCount;
  uniform vec4 uFish[16];
  uniform int uFishCount;
  // a fish seen from above (its own frame: nose at +x 0.5, tail at -0.5), its tail beating with phase ph
  float fishSil(vec2 l, float ph) {
    float back = 0.5 - l.x;
    l.y += sin(ph - l.x * 6.0) * 0.07 * back * back;
    float body = smoothstep(1.0, 0.75, length(vec2((l.x - 0.08) / 0.42, l.y / 0.12)));
    float tx = (-0.26 - l.x) / 0.24;
    float tail = smoothstep(-0.05, 0.1, tx) * smoothstep(1.0, 0.85, tx) * smoothstep(0.02, 0.0, abs(l.y) - (0.025 + tx * 0.15));
    tail *= 1.0 - smoothstep(0.55, 0.8, tx) * smoothstep(0.03, 0.0, abs(l.y) - (tx - 0.55) * 0.35);
    float fins = smoothstep(1.0, 0.6, length(vec2((l.x - 0.12) / 0.09, (abs(l.y) - 0.13) / 0.05)));
    return max(max(body, tail), fins);
  }
  // a ray: a broad diamond whose wingtips rise and fall, a long thin tail behind
  float raySil(vec2 l, float t) {
    float span = 0.5 * (0.82 + 0.18 * sin(t * 1.7));
    float edge = abs(l.y) / span + (l.x > 0.0 ? l.x / 0.3 : -l.x / 0.24) + (abs(l.y) / span) * (l.x > 0.0 ? 0.0 : 0.3) * sin(t * 1.7 + abs(l.y) * 4.0);
    float body = smoothstep(1.0, 0.85, edge + 0.12 * pow(abs(l.y) / span, 2.0));
    float tail = smoothstep(0.012, 0.004, abs(l.y + sin(t * 1.2 + l.x * 5.0) * 0.02 * (-l.x))) * step(l.x, -0.15) * step(-0.95, l.x);
    return max(body, tail);
  }
  vec3 sand(vec2 p) {
    float n = fbm3(p * 0.18);
    vec3 c = mix(vec3(0.42, 0.32, 0.18), vec3(0.56, 0.44, 0.26), n);
    // ripple marks left by the tide
    vec2 q = p + (vec2(noise(p * 0.25), noise(p * 0.25 + 4.0)) - 0.5) * 4.0;
    c *= 0.93 + 0.07 * sin(dot(q, vec2(0.38, 0.92)) * 3.4 + noise(p * 0.7) * 3.0);
    c *= 0.9 + 0.14 * noise(p * 7.0);
    // shells and pebbles, few and small
    vec2 cell = floor(p * 1.3), f = fract(p * 1.3) - 0.5;
    vec2 o = (vec2(hash(cell + 2.3), hash(cell + 8.1)) - 0.5) * 0.5;
    float shell = step(hash(cell + 5.5), 0.05) * smoothstep(0.1, 0.06, length(f - o));
    vec3 sc = hash(cell + 9.9) < 0.5 ? vec3(0.62, 0.42, 0.36) : vec3(0.7, 0.66, 0.6);
    return mix(c, sc, shell * 0.8);
  }
  float caustic(vec2 p, float t) {
    // light focused by the moving surface: bright ridges where two drifting noise fields cross, a net of
    // threads that crawls over the floor (a second, finer net on high detail)
    float a = noise(p + vec2(t * 0.42, t * 0.31));
    float b = noise(p * 1.27 - vec2(t * 0.36, -t * 0.22) + 5.3);
    float c = pow(1.0 - abs(a - b), 14.0);
    #ifndef LOW_DETAIL
    float a2 = noise(p * 2.1 + vec2(-t * 0.5, t * 0.4) + 9.1);
    float b2 = noise(p * 2.6 + vec2(t * 0.45, t * 0.33) + 2.7);
    c = c * 0.75 + pow(1.0 - abs(a2 - b2), 16.0) * 0.45;
    #endif
    return c;
  }
  void main() {
    vec2 p = vWorld.xz;
    holes(p);
    float t = uTime;

    // the nearest sandbar's shore (negative on the sand); a lost one sinks
    // (the shore runs along the mat's edge, its wander kept small enough that a channel of water always parts
    // two mats, which in a duel lie only ~1.3 apart)
    vec2 pw = p + (vec2(fbm3(p * 0.11 + 11.0), fbm3(p * 0.11 + 27.0)) - 0.5) * 1.3 + (vec2(noise(p * 0.55), noise(p * 0.55 + 5.0)) - 0.5) * 0.35;
    float s = 1e3;
    int owner = 0;
    float wander = fbm3(p * 0.07 + 3.0);     // the same field for every mat: once
    for (int i = 0; i < 4; i++) {
      if (i >= uMatCount) break;
      float d = matShape(p, pw, i, 2.6, 4.5, wander) + 0.25 + uMatLost[i] * 7.0;
      if (d < s) { s = d; owner = i; }
    }
    // the rocks' waterlines: ragged close to, plain circles farther off (where only the shelving depth reads them)
    float rockD = 1e3;
    for (int i = 0; i < 12; i++) {
      if (i >= uRockCount) break;
      vec4 r = uRocks[i];
      float d0 = length(p - r.xy) - r.z;
      if (d0 < 4.0) d0 -= r.z * (noise(p * 1.3 + r.xy) - 0.5) * 0.3 * smoothstep(4.0, 2.5, d0);
      rockD = min(rockD, d0);
    }
    // little sand islets out in the open water, kept well away from the mats (and from the rocks): within 4.5 of a
    // sandbar they can never be nearer than it, and aren't worked out
    if (s > 4.5) {
      float islet = (0.8 - fbm3(p * 0.045 + 50.0)) * 60.0;
      s = min(s, max(max(islet, 9.0 - s), 6.0 - rockD));
    }

    // the waterline: water lapping up the sand and back (> 0: under water). The sea is worked out only where it
    // shows, the beach only where the sand does
    float lap = 0.3 + 0.38 * sin(t * 0.55 + noise(p * 0.12) * 6.28);
    float wl = s + lap;
    float depth = min(clamp(s / 13.0, 0.0, 1.0), max(rockD, 0.0) / 9.0 + 0.05);

    vec3 water = vec3(0.0);
    if (wl > -0.06) {
      // the surface: wave trains whose slopes light it and bend the floor seen through it
      vec2 grad = vec2(0.0);
      vec2 d1 = vec2(0.8, 0.6), d2 = vec2(-0.45, 0.89), d3 = vec2(0.97, -0.24);
      grad += d1 * cos(dot(p, d1) * 0.9 + t * 1.1) * 0.9 * 0.08;
      grad += d2 * cos(dot(p, d2) * 1.6 - t * 1.4) * 1.6 * 0.035;
      grad += d3 * cos(dot(p, d3) * 2.9 + t * 1.9) * 2.9 * 0.012;
      #ifndef LOW_DETAIL
      float e = 0.15;
      float n0 = noise(p * 1.3 + vec2(t * 0.35, -t * 0.22));
      grad += vec2(noise(p * 1.3 + vec2(t * 0.35 + e * 1.3, -t * 0.22)) - n0, noise(p * 1.3 + vec2(t * 0.35, -t * 0.22 + e * 1.3)) - n0) / e * 0.06;
      #endif
      vec3 nrm = normalize(vec3(-grad.x, 1.0, -grad.y));

      // the floor shelves up around a rock to a rubbly shallow skirt
      vec2 bp = p + grad * 1.4 * (0.2 + depth);
      // the floor below: sand shelving down to darker ground, reefs and weed in the middle depths
      // (in the deepest water the bed shows through at a few percent: its detail, a fraction of a shade there, gives
      // way to the sand's plain colour)
      float detail = smoothstep(0.92, 0.8, depth);
      vec3 bed = vec3(0.49, 0.38, 0.22);
      if (detail > 0.0) bed = mix(bed, sand(bp), detail);
      bed *= mix(1.0, 0.5, smoothstep(0.0, 0.5, depth));
      float reef = detail > 0.0 ? smoothstep(0.6, 0.72, fbm3(bp * 0.16 + 70.0)) * smoothstep(0.15, 0.4, depth) * detail : 0.0;
      if (reef > 0.0) {
        vec3 reefCol = identity(owner, noise(bp * 0.35 + 60.0), mix(vec3(0.35, 0.12, 0.4), vec3(0.08, 0.3, 0.26), noise(bp * 0.8)));
        bed = mix(bed, reefCol * (0.4 + 0.5 * noise(bp * 3.0)), reef * 0.85);
      }
      float weedBand = smoothstep(0.12, 0.25, depth) * smoothstep(0.55, 0.35, depth);
      if (weedBand > 0.0) {
        float weed = smoothstep(0.66, 0.72, noise(bp * 0.5 + 90.0)) * weedBand * (0.6 + 0.4 * noise(bp * 4.0 + vec2(sin(t * 0.8), 0.0)));
        bed = mix(bed, vec3(0.03, 0.12, 0.05), weed * 0.45);
      }
      // boulders and rubble tumbled about the rocks' feet
      if (rockD < 3.4) {
        float rubble = smoothstep(2.6, 0.2, rockD + (noise(bp * 1.6) - 0.5) * 1.4);
        bed = mix(bed, mix(vec3(0.07, 0.07, 0.06), vec3(0.2, 0.18, 0.14), noise(bp * 3.3)) * (0.6 + 0.4 * noise(bp * 9.0)), rubble * 0.8);
      }
      // seagrass beds: long ribbons streaming in the current, swaying
      float sg = spot(bp, 0.0) * smoothstep(0.02, 0.1, depth);
      float lush = 0.0;
      vec3 sgCol = vec3(0.0);
      if (sg > 0.0) {
        // the current's direction wanders a little across the bed, the grass grows in clumps
        vec2 cur = normalize(vec2(0.81, 0.59) + (vec2(noise(bp * 0.15), noise(bp * 0.15 + 7.0)) - 0.5) * 0.9);
        vec2 sq = vec2(dot(bp, cur), dot(bp, vec2(-cur.y, cur.x)));
        sq.y += sin(t * 1.1 + sq.x * 0.7 + noise(bp * 0.3) * 4.0) * 0.12;
        float ribbons = noise(vec2(sq.x * 1.1, sq.y * 5.0)) * 0.55 + noise(vec2(sq.x * 2.3, sq.y * 11.0) + 3.0) * 0.45;
        ribbons *= 0.7 + 0.45 * smoothstep(0.25, 0.7, noise(bp * 0.9 + 40.0));
        lush = smoothstep(0.24, 0.52, ribbons) * sg;
        sgCol = mix(vec3(0.02, 0.06, 0.015), vec3(0.11, 0.22, 0.04), smoothstep(0.4, 0.85, ribbons));
        bed = mix(bed, sgCol, lush * 0.92);
      }

      // the water over it: clear and pale in the shallows, blue as it deepens
      vec3 shallow = vec3(0.015, 0.3, 0.3), mid = vec3(0.004, 0.13, 0.25), deep = vec3(0.002, 0.04, 0.14);
      vec3 wcol = mix(shallow, mid, smoothstep(0.0, 0.45, depth));
      wcol = mix(wcol, deep, smoothstep(0.45, 1.0, depth));
      float clarity = exp(-depth * 3.0);
      // seen through clear shallow water the sand turns turquoise: red is the first light the water takes
      water = mix(wcol, bed * vec3(0.1, 0.62, 0.6), clarity * 0.8);
      // a seagrass bed shows from above as a dark meadow under the water, its ribbons catching the light
      water = mix(water, water * 0.3 + sgCol * 0.45, lush * 0.7);
      if (depth < 0.8) water += caustic(bp * 0.9, t) * (0.08 + clarity) * vec3(0.11, 0.25, 0.21) * smoothstep(0.8, 0.15, depth) * (1.0 - lush * 0.5);
      // fish: dark shapes gliding through the water (seen through its bent surface), their shadows on the bed
      // beneath, set off away from the sun; none over the sand
      float swim = smoothstep(0.03, 0.12, depth);
      if (swim > 0.0) {
        float fish = 0.0, fishShadow = 0.0;
        vec2 shadowOff = vec2(0.42, -0.48) * (0.6 + depth * 3.0);
        for (int i = 0; i < 16; i++) {
          if (i >= uFishCount) break;
          vec4 f = uFish[i];
          float L = abs(f.w);
          vec2 q = bp - f.xy, qs = q - shadowOff;
          float reach = L * L * (f.w < 0.0 ? 1.2 : 0.4);
          bool nearF = dot(q, q) < reach, nearS = dot(qs, qs) < reach;
          if (!nearF && !nearS) continue;
          vec2 dir = vec2(cos(f.z), sin(f.z)), side = vec2(-dir.y, dir.x);
          float ph = t * (f.w < 0.0 ? 1.0 : 9.0) + float(i) * 1.7;
          if (nearF) {
            vec2 l = vec2(dot(q, dir), dot(q, side)) / L;
            fish = max(fish, f.w < 0.0 ? raySil(l, ph) : fishSil(l, ph));
          }
          if (nearS) {
            vec2 l = vec2(dot(qs, dir), dot(qs, side)) / L;
            fishShadow = max(fishShadow, f.w < 0.0 ? raySil(l, ph) : fishSil(l, ph));
          }
        }
        water *= 1.0 - fishShadow * swim * clarity * 0.35;
        water = mix(water, water * 0.22 + vec3(0.0, 0.01, 0.025), fish * swim * (0.88 - depth * 0.3));
      }
      // sun glints off the wave slopes, and a little sky at the grazing angles
      vec3 view = normalize(cameraPosition - vWorld);
      vec3 sun = normalize(vec3(-0.35, 0.85, 0.4));
      float spec = pow(max(dot(nrm, normalize(sun + view)), 0.0), 900.0);
      water += vec3(1.0, 0.97, 0.9) * spec * 2.5;
      water += vec3(0.05, 0.12, 0.16) * pow(1.0 - max(dot(nrm, view), 0.0), 3.0);
    }

    // the shore: wet sand behind the water's edge, foam at it and drifting out
    vec3 beach = vec3(0.0);
    if (wl < 0.06) {
      beach = sand(p);
      // washed up along the shore: weed in dark green tangles, a bleached stick of driftwood now and then
      float shore = smoothstep(-3.0, -0.8, s) * smoothstep(0.2, -0.6, s);
      if (shore > 0.0) {
        vec2 wc = floor(p * 0.7), wf = fract(p * 0.7) - 0.5;
        vec2 wo = (vec2(hash(wc + 4.0), hash(wc + 6.0)) - 0.5) * 0.5;
        float wrack = step(hash(wc + 12.0), 0.22) * smoothstep(0.22, 0.1, length((wf - wo) * vec2(1.0, 2.2))) * (0.6 + 0.4 * noise(p * 9.0)) * shore;
        beach = mix(beach, vec3(0.05, 0.1, 0.035), wrack * 0.75);
      }
      vec2 dc = floor(p * 0.25), df = fract(p * 0.25) - 0.5;
      float ang = hash(dc + 1.0) * 3.14;
      vec2 dl = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * (df - (vec2(hash(dc + 2.0), hash(dc + 3.0)) - 0.5) * 0.4);
      float drift = step(hash(dc + 7.0), 0.18) * smoothstep(0.05, 0.02, abs(dl.y)) * smoothstep(0.32, 0.26, abs(dl.x)) * smoothstep(-3.5, -1.0, s) * step(s, -0.4);
      beach = mix(beach, mix(vec3(0.36, 0.3, 0.22), vec3(0.2, 0.15, 0.1), smoothstep(-0.02, 0.04, dl.y)), drift);
      beach *= 1.0 - smoothstep(-1.8, 0.0, s + lap * 0.5) * 0.32;     // wet sand near the water
    }
    vec3 col = mix(beach, water, smoothstep(-0.06, 0.06, wl));
    // a thin sheet of water running up over the sand shows lighter
    col = mix(col, beach * vec3(0.75, 0.9, 0.9), smoothstep(-0.5, 0.0, wl) * smoothstep(0.06, -0.06, wl) * 0.5);
    // foam, each layer worked out only in the band where it can show
    float foam = 0.0;
    float edge = smoothstep(0.22, 0.0, abs(wl - 0.06));
    if (edge > 0.0) {
      float lace = smoothstep(0.32, 0.62, noise(p * 2.4 - vec2(t * 0.15, 0.0)) * 0.7 + noise(p * 6.5 + t * 0.2) * 0.3);
      foam = edge * (0.55 + 0.45 * lace);
    }
    bool outBand = s > 0.2 && s < 3.1;
    float lace2 = outBand || rockD < 2.2 ? smoothstep(0.5, 0.75, noise(p * 1.7 + vec2(0.0, t * 0.1))) : 0.0;
    if (outBand) {
      float out1 = fract(t * 0.07 + noise(p * 0.2) * 0.25);
      foam += smoothstep(0.14, 0.0, abs(s - 0.35 - out1 * 2.6)) * (1.0 - out1) * lace2 * 0.45;
    }
    foam *= smoothstep(9.0, 2.0, s);
    // the swell breaking white about the rocks, and a ring of it spreading off them
    if (rockD < 0.9) {
      float surge = 0.12 + 0.12 * sin(t * 1.3 + noise(p * 0.5) * 6.28);
      float rockLace = smoothstep(0.3, 0.7, noise(p * 3.1 + vec2(t * 0.3, -t * 0.2)) * 0.6 + noise(p * 0.9 - t * 0.1) * 0.4);
      foam += smoothstep(0.3, 0.0, abs(rockD - surge + (noise(p * 1.7) - 0.5) * 0.5)) * rockLace;
    }
    if (rockD < 2.2) {
      float out2 = fract(t * 0.12 + noise(p * 0.3) * 0.3);
      foam += smoothstep(0.12, 0.0, abs(rockD - 0.2 - out2 * 1.8)) * (1.0 - out2) * lace2 * 0.4;
    }
    col = mix(col, vec3(0.86, 0.9, 0.9), clamp(foam, 0.0, 1.0) * 0.9);
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

/**
 * The basilica: the Blender floor (marble, the gilded medallion, the stained glass light on it) under the mats, which
 * are crimson carpet runners as a church lays down its aisles: a woven nap, a darker border with a gold thread, a
 * gold edge, the marble just round it in their shadow. The carpets are lit by the same light as the floor, read
 * from a lightmap rendered with it (uFloorLight: that light on a white floor), so the window pools lie across them
 * too; a lost player's carpet burns away to the scorched marble. Braziers (uSpots, kind 2) and candelabra (kind 3) throw warm,
 * flickering pools round where they stand. The nave falls into shadow away from the table.
 */
const ORZHOV_MAIN = /* glsl */ `
  uniform sampler2D uFloorLight;
  uniform float uHasLight;
  void main() {
    vec2 p = vWorld.xz;
    holes(p);
    vec2 fuv = vec2(0.5 + (p.x - uFloorRect.x) / uFloorRect.z, ORZ_V - (p.y - uFloorRect.y) / uFloorRect.w);
    float inside = smoothstep(0.0, 0.025, fuv.x) * smoothstep(1.0, 0.975, fuv.x) * smoothstep(0.0, 0.025, fuv.y) * smoothstep(1.0, 0.975, fuv.y);
    vec3 col = vec3(0.05, 0.045, 0.055) * (0.75 + 0.5 * fbm(p * 0.07));
    if (uHasFloor > 0.5) {
      vec3 f = texture2D(uFloor, clamp(fuv, 0.0, 1.0)).rgb;
      // a touch darker than rendered, the brightest light (the window pools) eased off so the cards stay brightest
      f = f * 0.8 / (1.0 + dot(f, vec3(0.3, 0.5, 0.2)) * 0.35);
      col = mix(col, f, inside);
    }
    // the light falling here (for the carpets): the lightmap, or a dim even light until it has loaded
    vec3 light = vec3(0.12);
    if (uHasLight > 0.5) light = mix(light, texture2D(uFloorLight, clamp(fuv, 0.0, 1.0)).rgb, inside);
    // warm pools round the braziers and candelabra, flickering
    vec3 warm = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      if (i >= uSpotCount) break;
      vec4 s = uSpots[i];
      if (s.w < 1.5) continue;
      float d = length(p - s.xy) / s.z;
      float flick = 0.82 + 0.1 * sin(uTime * 7.3 + s.x) + 0.08 * sin(uTime * 13.1 + s.y * 1.7);
      warm += vec3(1.0, 0.5, 0.18) * exp(-d * d * 2.6) * flick * (s.w > 2.5 ? 0.35 : 0.7);
    }
    col += col * warm * 2.0 + vec3(0.12, 0.045, 0.012) * warm;
    light += warm * 0.35;
    // the carpets
    for (int i = 0; i < 4; i++) {
      if (i >= uMatCount) break;
      vec4 b = uMats[i];
      float sd = sdBox(p, b);
      if (sd > 0.45) continue;
      // the marble round a carpet lies in its shadow
      float lost = uMatLost[i];
      if (sd > 0.0) { col *= 1.0 - 0.35 * smoothstep(0.45, 0.0, sd) * (1.0 - lost); continue; }
      // crimson wool: a fine weave, the nap brushed lighter and darker in drifts, worn a little paler where walked
      float weave = 0.92 + 0.08 * sin(p.x * 38.0) * sin(p.y * 38.0);
      float nap = 0.82 + 0.36 * fbm(p * 0.9 + float(i) * 5.0);
      vec3 wool = vec3(0.2, 0.014, 0.02) * weave * nap;
      // a border band of deeper red with a gold thread through it, then a gold edge
      float border = smoothstep(-1.05, -0.95, sd);
      wool = mix(wool, vec3(0.11, 0.008, 0.013) * weave, border);
      float thread = smoothstep(0.05, 0.015, abs(sd + 0.6));
      float edge = smoothstep(-0.16, -0.1, sd);
      vec3 gold = vec3(0.62, 0.42, 0.14) * (0.8 + 0.4 * noise(p * 3.0));
      wool = mix(wool, gold, max(thread * 0.85, edge));
      vec3 carpet = wool * (0.3 + light * 1.7);
      // the edge rolls down to the floor, a little darker
      carpet *= 0.85 + 0.15 * smoothstep(0.0, -0.3, sd);
      if (lost <= 0.0) { col = carpet; continue; }
      // a lost player's carpet burns away: a ragged front of flame eats across it (where the noise field is below
      // the front it's gone), charring it just ahead; behind, the marble it lay on, scorched. Cinders rise from the
      // front (table.ts)
      float n = fbm(p * 0.32 + float(i) * 9.1) * 0.8 + noise(p * 2.3) * 0.2;
      float front = lost * 1.3 - 0.15;
      float gone = smoothstep(n - 0.015, n + 0.015, front);
      float charred = smoothstep(n - 0.14, n - 0.01, front);
      carpet = mix(carpet, vec3(0.02, 0.012, 0.01), charred);
      vec3 scorched = col * mix(0.42, 0.6, noise(p * 1.1 + float(i)));
      vec3 burnt = mix(carpet, scorched, gone);
      float flick = 0.75 + 0.25 * sin(uTime * 17.0 + p.x * 3.1) * sin(uTime * 11.0 + p.y * 2.3);
      float flame = smoothstep(0.07, 0.0, abs(front - n)) * step(lost, 0.995);
      burnt += vec3(1.0, 0.42, 0.08) * flame * flick * 2.2 + vec3(1.0, 0.8, 0.4) * smoothstep(0.025, 0.0, abs(front - n)) * flick * step(lost, 0.995);
      col = burnt;
    }
    // lit from the middle: the nave falls into shadow away from the table
    col *= mix(1.0, 0.4, smoothstep(24.0, 60.0, length(p - uCircle.xy)));
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

/**
 * The enclave: the Blender floor (the flagstone plaza in its clearing, the tree of life, the sunlight on them) under the
 * mats, which are the clearing itself (a touch dimmer, so the cards read) drawn round by a living vine: two strands
 * twisting round each other along each edge, leaves sprouting off them on alternate sides, a bud here and there, a soft
 * shadow under them. Lit by the lightmap rendered with the floor (the dappled light and the low sun's shafts lie across
 * them) and the lanterns' pools (uSpots kind 2). A lost player's vine browns and wilts (after the brambles take their
 * board, vines.ts).
 * The clearing falls into shadow toward the trees.
 */
const SELESNYA_MAIN = /* glsl */ `
  uniform sampler2D uFloorLight;
  uniform float uHasLight;
  // the canopy moving overhead: soft shade drifting and swaying over the clearing (0 shade .. 1 lit)
  float leafShade(vec2 p) {
    vec2 sway = vec2(sin(uTime * 0.6), cos(uTime * 0.45)) * 0.35;
    float a = noise(p * 0.16 + vec2(uTime * 0.012, uTime * 0.008) + sway * 0.4);
    float b = noise(p * 0.42 - vec2(uTime * 0.02, -uTime * 0.015) + sway);
    return smoothstep(0.3, 0.72, a * 0.6 + b * 0.4);
  }
  void main() {
    vec2 p = vWorld.xz;
    holes(p);
    vec2 fuv = vec2(0.5 + (p.x - uFloorRect.x) / uFloorRect.z, ORZ_V - (p.y - uFloorRect.y) / uFloorRect.w);
    float inside = smoothstep(0.0, 0.025, fuv.x) * smoothstep(1.0, 0.975, fuv.x) * smoothstep(0.0, 0.025, fuv.y) * smoothstep(1.0, 0.975, fuv.y);
    vec3 col = vec3(0.03, 0.05, 0.015) * (0.75 + 0.5 * fbm(p * 0.07));
    // the tree of life's gold (told from the stone and moss by its colour), kept warm in the shade below
    float gold = 0.0;
    if (uHasFloor > 0.5) {
      vec3 f = texture2D(uFloor, clamp(fuv, 0.0, 1.0)).rgb;
      gold = smoothstep(0.1, 0.25, (f.r + f.g) * 0.5 - f.b) * smoothstep(0.0, 0.08, f.r - f.g + 0.06) * inside;
      f = f * 0.85 / (1.0 + dot(f, vec3(0.3, 0.5, 0.2)) * 0.35);
      col = mix(col, f, inside);
    }
    vec3 light = vec3(0.12);
    if (uHasLight > 0.5) light = mix(light, texture2D(uFloorLight, clamp(fuv, 0.0, 1.0)).rgb, inside);
    // the lanterns' warm pools, a gentle flicker
    vec3 warm = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      if (i >= uSpotCount) break;
      vec4 s = uSpots[i];
      if (s.w < 1.5) continue;
      float d = length(p - s.xy) / s.z;
      float flick = 0.92 + 0.05 * sin(uTime * 5.3 + s.x) + 0.03 * sin(uTime * 9.1 + s.y);
      warm += vec3(1.0, 0.78, 0.4) * exp(-d * d * 2.6) * flick * (s.w > 2.5 ? 0.3 : 0.6);
    }
    col += col * warm * 1.6 + vec3(0.08, 0.06, 0.02) * warm;
    light += warm * 0.35;
    for (int i = 0; i < 4; i++) {
      if (i >= uMatCount) break;
      vec4 b = uMats[i];
      float sd = sdBox(p, b);
      float lost = uMatLost[i];
      if (sd > 0.0) continue;
      // the floor shows through, a touch dimmer so the cards read; the area is drawn by a living vine along its edge:
      // two strands twisting round each other, leaves sprouting off them on alternate sides, now and then a bud
      vec3 bed = col * 0.86;
      vec2 c0 = (b.xy + b.zw) * 0.5, hb = (b.zw - b.xy) * 0.5;
      float along = perimeter(p - c0, hb) * 4.0 * (hb.x + hb.y);
      float wob = (noise(vec2(along * 0.25, float(i) * 3.0)) - 0.5) * 0.35;
      float line = sd + 0.7 + wob;
      float o1 = 0.24 * sin(along * 0.95 + float(i));
      float o2 = 0.24 * sin(along * 0.95 + float(i) + 3.1416);
      float d1 = abs(line - o1), d2 = abs(line - o2);
      float strand = max(smoothstep(0.12, 0.06, d1), smoothstep(0.1, 0.05, d2) * 0.9);
      // leaves: one every 0.75 along, each side in turn, a pointed oval angled off the stem
      float cellL = floor(along / 1.2);
      float side = mod(cellL, 2.0) * 2.0 - 1.0;
      float u = (fract(along / 1.2) - 0.5) * 1.2;
      float v = (line - o1) * side;
      float tilt = 0.7;
      vec2 lq = vec2(u * cos(tilt) - v * sin(tilt), u * sin(tilt) + v * cos(tilt)) - vec2(0.18, 0.3);
      float leafD = (lq.x * lq.x) / (0.36 * 0.36) + (lq.y * lq.y) / (0.15 * 0.15);
      float leaf = smoothstep(1.0, 0.75, leafD) * step(0.25, hash(vec2(cellL, float(i) + 1.0)));
      float rib = smoothstep(0.022, 0.0, abs(lq.y)) * step(leafD, 1.0);
      // buds: a few small blossoms on the strands
      float bud = smoothstep(0.13, 0.08, length(vec2(u - 0.3, line - o2))) * step(0.86, hash(vec2(cellL, float(i) + 7.0)));
      // a soft shadow under it all on the stone
      float shade = smoothstep(0.55, 0.0, abs(line - 0.12));
      bed *= 1.0 - 0.4 * shade;
      vec3 lit = 0.35 + light * 1.9;
      float hue = hash(vec2(cellL, float(i) + 3.0));
      // brown and gold, to stand out against the green floor: bark-brown strands, leaves from olive-gold to gilt
      vec3 leafCol = mix(vec3(0.42, 0.3, 0.07), vec3(0.78, 0.58, 0.16), hue) * (0.85 + 0.3 * (1.0 - leafD));
      leafCol = mix(leafCol, vec3(0.95, 0.78, 0.35), rib * 0.6);
      vec3 stemCol = vec3(0.26, 0.15, 0.06) * (0.8 + 0.4 * noise(vec2(along * 6.0, 0.0)));
      vec3 budCol = hash(vec2(cellL, 11.0)) > 0.5 ? vec3(0.95, 0.9, 0.82) : vec3(0.92, 0.55, 0.62);
      // once the player has lost, the vine dulls to a dead grey-brown and wilts
      vec3 brown = vec3(0.16, 0.12, 0.08);
      leafCol = mix(leafCol, brown * (0.8 + 0.3 * hue), lost);
      stemCol = mix(stemCol, brown * 0.6, lost);
      bed = mix(bed, stemCol * lit, strand);
      bed = mix(bed, leafCol * lit, leaf * (1.0 - lost * 0.5));
      bed = mix(bed, budCol * lit, bud * (1.0 - lost));
      col = bed;
    }
    // the canopy's shade moving over everything (the floor's own dapples are still; these drift and sway over them)
    col *= 0.78 + 0.34 * leafShade(p);
    // a clearing deep in the woods: under the canopy the stone sinks into a cool green shade, and only where the sun
    // gets through (the lightmap's dapples and, strongest, the low sun's shafts between the trunks) is it warm and
    // bright, so the light falls on the clearing in pools and the eye goes to them
    float sunL = dot(light, vec3(0.333));
    float sun = smoothstep(0.3, 0.92, sunL);
    float shaft = smoothstep(0.78, 0.95, sunL);
    vec3 shadeTint = mix(vec3(0.34, 0.42, 0.36), vec3(0.62, 0.5, 0.3), gold);
    col *= mix(shadeTint, vec3(1.0, 0.95, 0.8), sun) + vec3(0.12, 0.09, 0.03) * shaft;
    // the tone curve: highlights rolled off (the pale stone stops glaring), mid-tones left as they are, and an S in
    // the shadows so the unlit ground keeps its depth and detail rather than going murky; colour a little richer
    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    float knee = 0.42;
    float hi = lum > knee ? knee + (lum - knee) / (1.0 + (lum - knee) * 3.2) : lum;
    float sh = smoothstep(0.0, knee, hi);
    float curved = lum > knee ? hi : hi * (0.85 + 0.15 * sh);
    col *= curved / max(lum, 1e-4);
    col = mix(vec3(dot(col, vec3(0.299, 0.587, 0.114))), col, 1.12);
    // the woods close in round the clearing: darkening from just past the plaza into the trees
    col *= mix(1.0, 0.3, smoothstep(16.0, 52.0, length(p - uCircle.xy)));
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

/**
 * The fortress: the Blender floor (the courtyard's flagstones and yards, the dais, the afternoon sun and the
 * battlements' shadows on them) under the mats, which are sparring rings marked out on the paving as the courtyard's
 * drill lines are: the stone a touch dimmer so the cards read, a gold line inlaid round the edge with a ring at each
 * corner, a chalk line inside it, scuffed. Lit by the lightmap rendered with the floor and the braziers' pools
 * (uSpots kind 2). A lost player's ring is scorched: a front of fire runs across it, leaving the stone blackened and
 * the gold tarnished, embers glowing in the cracks and dying away. The low afternoon sun warms it all, a haze glowing
 * on its side; the clouds' shadows drift
 * over it from above (clouds.ts). The courtyard falls into shadow toward the walls.
 */
const BOROS_MAIN = /* glsl */ `
  uniform sampler2D uFloorLight;
  uniform float uHasLight;
  // where the floor's gold is (arenas/boros render.py gold), to shade it as metal
  uniform sampler2D uGold;
  uniform float uHasGold;
  // gold as metal under the afternoon sun, shaded the way real-time renderers shade metal (GGX microfacets, Schlick fresnel):
  // F0 its reflectance (gold's colour, worn a little by the render's own shading), wear 0..1 roughening it, tilt how an
  // edge falls away. The surface is smooth (only a broad, gentle unevenness: nothing finer than the screen can show); it
  // mirrors the sky, blurred by its roughness (bright sky overhead, the warmer walls toward the horizon), and the sun
  // gives it a soft highlight where its reflection meets the eye
  vec3 metal(vec3 F0, vec2 p, vec2 tilt, float wear) {
    vec2 wob = vec2(noise(p * 0.9) - 0.5, noise(p * 0.9 + 9.0) - 0.5) * 0.05;
    vec3 N = normalize(vec3(tilt.x + wob.x, 1.0, tilt.y + wob.y));
    vec3 V = normalize(cameraPosition - vWorld);
    // the afternoon sun: low over the right-hand wall, a little toward the gatehouse (fortress.py SUN_FROM)
    vec3 L = normalize(vec3(0.908, 0.292, -0.296));
    vec3 H = normalize(L + V);
    float nl = max(dot(N, L), 0.0), nv = max(dot(N, V), 1e-3), nh = max(dot(N, H), 0.0), vh = max(dot(V, H), 0.0);
    float rough = mix(0.3, 0.52, wear);
    float a2 = rough * rough * rough * rough;
    float dd = nh * nh * (a2 - 1.0) + 1.0;
    float D = a2 / (3.14159 * dd * dd);
    float k = (rough + 1.0) * (rough + 1.0) / 8.0;
    float G = (nl / (nl * (1.0 - k) + k)) * (nv / (nv * (1.0 - k) + k));
    vec3 F = F0 + (1.0 - F0) * pow(1.0 - vh, 5.0);
    vec3 sun = D * G * F / (4.0 * nl * nv + 1e-4) * nl * vec3(1.0, 0.93, 0.8) * 1.4;
    vec3 R = reflect(-V, N);
    // (the scene warms and exposes everything up after this, so the sky is pitched low here: gold stays a deep,
    // saturated gold, darker than the pale stone round it, as real gold inlay is)
    vec3 sky = mix(vec3(0.3, 0.24, 0.17), vec3(0.46, 0.48, 0.52), smoothstep(-0.05, 0.85, R.y)) * (1.0 - 0.35 * rough);
    vec3 Fe = F0 + (1.0 - F0) * pow(1.0 - nv, 5.0);
    return sky * Fe + sun;
  }
  void main() {
    vec2 p = vWorld.xz;
    holes(p);
    vec2 fuv = vec2(0.5 + (p.x - uFloorRect.x) / uFloorRect.z, ORZ_V - (p.y - uFloorRect.y) / uFloorRect.w);
    float inside = smoothstep(0.0, 0.025, fuv.x) * smoothstep(1.0, 0.975, fuv.x) * smoothstep(0.0, 0.025, fuv.y) * smoothstep(1.0, 0.975, fuv.y);
    vec3 col = vec3(0.06, 0.045, 0.03) * (0.75 + 0.5 * fbm(p * 0.07));
    if (uHasFloor > 0.5) {
      vec3 f = texture2D(uFloor, clamp(fuv, 0.0, 1.0)).rgb;
      // full strength: a sunny courtyard (the other arenas ease their floors off; this one wants all its light, and the
      // render is lit as brightly as it should look: the sunlit stone two and a half times the shade, as in sun)
      f = f * 0.98;
      col = mix(col, f, inside);
      // the gold, shaded as metal: its own colour (the render's wear and shading kept in its brightness), its edges
      // found from the mask's slope
      if (uHasGold > 0.5) {
        float g = texture2D(uGold, clamp(fuv, 0.0, 1.0)).r * inside;
        if (g > 0.01) {
          // the edges' slope, read over a few texels so the bevel is soft rather than a stair-stepped line
          vec2 tx = vec2(3.0 / 2048.0, 0.0), ty = vec2(0.0, 3.0 / 1836.0);
          float gx = texture2D(uGold, fuv + tx).r - texture2D(uGold, fuv - tx).r;
          float gv = texture2D(uGold, fuv + ty).r - texture2D(uGold, fuv - ty).r;
          float lum = dot(f, vec3(0.299, 0.587, 0.114));
          // gold's reflectance, a touch lower where the render shaded it darker (the aged gold, worn hollows)
          vec3 F0 = vec3(1.0, 0.71, 0.29) * clamp(0.6 + 0.65 * lum, 0.55, 1.05);
          float wear = smoothstep(0.35, 0.75, noise(p * 0.35)) * 0.7;
          col = mix(col, metal(F0, p, vec2(-gx, gv) * 0.35, wear), g);
        }
      }
    }
    vec3 light = vec3(0.12);
    if (uHasLight > 0.5) light = mix(light, texture2D(uFloorLight, clamp(fuv, 0.0, 1.0)).rgb, inside);
    // the braziers' warm pools, flickering
    vec3 warm = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      if (i >= uSpotCount) break;
      vec4 s = uSpots[i];
      if (s.w < 1.5) continue;
      float d = length(p - s.xy) / s.z;
      float flick = 0.84 + 0.09 * sin(uTime * 7.1 + s.x) + 0.07 * sin(uTime * 12.7 + s.y * 1.3);
      warm += vec3(1.0, 0.52, 0.2) * exp(-d * d * 2.6) * flick * 0.6;
    }
    col += col * warm * 1.8 + vec3(0.1, 0.04, 0.012) * warm;
    light += warm * 0.35;
    for (int i = 0; i < 4; i++) {
      if (i >= uMatCount) break;
      vec4 b = uMats[i];
      float sd = sdBox(p, b);
      if (sd > 0.25) continue;
      float lost = uMatLost[i];
      // a soft shadow off the ring's gold, just outside it
      if (sd > 0.0) { col *= 1.0 - 0.18 * smoothstep(0.25, 0.0, sd) * (1.0 - lost); continue; }
      vec3 lit = 0.35 + light * 1.8;
      // the floor shows through, dimmed and its colour eased (the dais's red and gold under the cards would compete)
      vec3 bed = mix(vec3(dot(col, vec3(0.299, 0.587, 0.114))), col, 0.62) * 0.8;
      // the gold line inlaid round the edge, and a ring where it turns each corner
      vec2 c0 = (b.xy + b.zw) * 0.5, hb = (b.zw - b.xy) * 0.5;
      vec2 q = abs(p - c0) - hb + 0.36;
      float corner = length(q);
      float goldLine = smoothstep(0.1, 0.06, abs(sd + 0.36));
      float node = smoothstep(0.1, 0.06, abs(corner - 0.42)) * step(0.0, q.x + 0.6) * step(0.0, q.y + 0.6);
      // the gold as metal, like the floor's: each edge of the line bevelled (falling away across it, outward and inward)
      float across = sd + 0.36;
      vec2 out2 = normalize(vec2(sdBox(p + vec2(0.02, 0.0), b) - sdBox(p - vec2(0.02, 0.0), b), sdBox(p + vec2(0.0, 0.02), b) - sdBox(p - vec2(0.0, 0.02), b)) + 1e-5);
      vec2 tilt = out2 * clamp(across / 0.1, -1.0, 1.0) * smoothstep(0.03, 0.09, abs(across)) * 0.35;
      vec3 gold = metal(vec3(1.0, 0.71, 0.29) * (0.7 + 0.3 * lit), p, tilt, smoothstep(0.35, 0.75, noise(p * 0.35)) * 0.7);
      // the chalk line inside, scuffed through in places
      float chalk = smoothstep(0.075, 0.035, abs(sd + 1.0)) * smoothstep(0.32, 0.6, noise(p * 1.3 + float(i) * 7.0) * 0.75 + noise(p * 6.0) * 0.25);
      vec3 white = vec3(0.78, 0.76, 0.7) * lit * 0.62;
      // the paving inside the ring scuffed a little paler by feet, between the chalk and the gold
      bed *= 1.0 + 0.05 * smoothstep(-0.95, -0.4, sd) * (1.0 - lost);
      vec3 ring = mix(bed, white, chalk * 0.85);
      ring = mix(ring, gold, max(goldLine, node));
      if (lost <= 0.0) { col = ring; continue; }
      // a lost player's ring is scorched: the fire runs across it as a ragged front (gone where the noise field is
      // under the front), the stone behind blackened, the gold tarnished, embers in the cracks glowing and dying
      float n = fbm(p * 0.3 + float(i) * 9.1) * 0.8 + noise(p * 2.2) * 0.2;
      float front = lost * 1.3 - 0.15;
      float burnt = smoothstep(n - 0.02, n + 0.06, front);
      // the stone blackened: soot laid on in blotches, heaviest in drifts, the paving's pattern still showing through
      vec3 scorched = bed * mix(0.36, 0.52, noise(p * 1.4 + float(i)));
      float soot = smoothstep(0.3, 0.72, fbm(p * 0.45 + float(i) * 4.0) * 0.75 + noise(p * 2.6) * 0.25);
      scorched = mix(scorched, vec3(0.035, 0.028, 0.022), soot * 0.75);
      // the gold tarnished almost black, a dull glint left
      scorched = mix(scorched, vec3(0.13, 0.09, 0.05) * lit * 0.5, max(goldLine, node) * 0.85);
      // embers in the cracks behind the fire, cooling as it finishes
      float cracks = smoothstep(0.028, 0.0, abs(noise(p * 1.8 + float(i) * 3.0) - 0.5)) * burnt;
      float cooling = 1.0 - smoothstep(0.35, 1.0, lost);
      float glow = 0.7 + 0.3 * sin(uTime * 3.0 + p.x * 2.0 + p.y);
      scorched += vec3(1.0, 0.32, 0.05) * cracks * cooling * glow * 1.1;
      vec3 out_ = mix(ring, scorched, burnt);
      // the fire's front: a band of flame with a white-hot edge, and the stone just ahead of it browning
      float ahead = smoothstep(0.08, 0.0, n - front) * (1.0 - burnt);
      out_ *= 1.0 - 0.35 * ahead * step(lost, 0.995);
      float flick = 0.75 + 0.25 * sin(uTime * 17.0 + p.x * 3.1) * sin(uTime * 11.0 + p.y * 2.3);
      float flame = smoothstep(0.05, 0.0, abs(front - n)) * step(lost, 0.995);
      out_ += vec3(1.0, 0.38, 0.06) * flame * flick * 1.5 + vec3(1.0, 0.75, 0.4) * smoothstep(0.012, 0.0, abs(front - n)) * flick * 0.8 * step(lost, 0.995);
      col = out_;
    }
    // the afternoon sun: the stone warm and golden (the clouds' shadows are laid over it all from above: clouds.ts)
    col *= vec3(1.2, 1.06, 0.86);
    // and the air toward it glowing, a warm haze rising on the sun's side of the courtyard (over the right wall, a
    // little toward the gatehouse), lighting even the shade there, as in the concept art
    float toSun = dot(p - uCircle.xy, vec2(0.95, -0.31));
    col += vec3(1.0, 0.66, 0.34) * 0.07 * smoothstep(10.0, 60.0, toSun) * (0.85 + 0.15 * noise(p * 0.05 + uTime * 0.02));
    // the tone curve: only the brightest highlights rolled off, so the sunlit stone stays bright but the cards still
    // read brightest
    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    float knee = 0.72;
    float hi = lum > knee ? knee + (lum - knee) / (1.0 + (lum - knee) * 3.0) : lum;
    col *= hi / max(lum, 1e-4);
    col = mix(vec3(dot(col, vec3(0.299, 0.587, 0.114))), col, 1.08);
    col *= mix(1.0, 0.6, smoothstep(40.0, 70.0, length(p - uCircle.xy)));
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

/** The full fragment shader for an environment's floor. ringV: where the ritual painting's ring sits (Stage). */
export function floorFragment(id: EnvId, ringV: number): string {
  if (id === 'orzhov') return PRELUDE + ORZHOV_MAIN.replace('ORZ_V', ORZHOV_FLOOR.v.toFixed(4));
  if (id === 'selesnya') return PRELUDE + SELESNYA_MAIN.replace('ORZ_V', SELESNYA_FLOOR.v.toFixed(4));
  if (id === 'boros') return PRELUDE + BOROS_MAIN.replace('ORZ_V', BOROS_FLOOR.v.toFixed(4));
  const main = id === 'shoals' ? SHOALS_MAIN : ritualMain(ringV.toFixed(3));
  return PRELUDE + main;
}
