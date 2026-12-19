// What every rebuilt card material shares with the game's own card materials (scene/cardMesh.ts): the dissolve that
// eats a card away (death, exile) with a glowing rim, the faded grey of a phased-out card, the tint the card object
// sets (dimmed, or flushed red when it's hurt), and the table's light. Plus the view and the light in the card's own
// space (x right, y up, z out of the face), worked out per vertex, so tilting a card, or the camera moving round it,
// is what moves its finish, its depth and its pop-out.

import * as THREE from 'three';

/** one clock for every rebuilt card (seconds), advanced by the cards' tick */
export const CLOCK = { value: 0 };

/** whose cards wear Card Bling: the player at this table (set by main.ts); everyone else's stay printed */
export const BLING_OWNER = { id: -1 };

/** where the light comes from, in the world: above the table and a little toward the near side and the left */
const LIGHT_WORLD = new THREE.Vector3(-0.3, 0.9, 0.8).normalize();

/**
 * The uniforms: the card object's dissolve and phase (shared objects, so its setDissolve and phase reach these
 * materials too), the tint, the table's light (uLit) and the clock.
 */
export function cardUniforms(shared) {
  return {
    uDissolve: shared.uDissolve, uEdge: shared.uEdge, uPhase: shared.uPhase,
    uTint: { value: new THREE.Color(1, 1, 1) }, uLit: { value: 1 },
    uTime: CLOCK, uLightW: { value: LIGHT_WORLD },
  };
}

export const CARD_VERT = /* glsl */ `
  uniform vec3 uLightW;
  varying vec2 vUv;
  varying vec3 vView;   // toward the eye, in the card's own space (not normalized)
  varying vec3 vLight;  // toward the light, in the card's own space
  void main() {
    vUv = uv;
    vec4 world = modelMatrix * vec4(position, 1.0);
    mat3 toCard = inverse(mat3(modelMatrix));
    vView = toCard * (cameraPosition - world.xyz);
    vLight = toCard * uLightW;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

/** the card object's effects, applied to the finished colour (linear) and opacity */
export const CARD_FX_GLSL = /* glsl */ `
  uniform float uDissolve, uPhase, uLit; uniform vec3 uEdge, uTint;
  float dHash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
  float dNoise(vec2 p) { vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
    return mix(mix(dHash(i), dHash(i+vec2(1,0)), u.x), mix(dHash(i+vec2(0,1)), dHash(i+vec2(1,1)), u.x), u.y); }
  void cardFx(inout vec3 col, inout float alpha, vec2 uv) {
    col *= uTint * uLit;
    // compiled in only while the card dissolves: a shader that can discard loses the GPU's hidden-surface removal,
    // and every card in a pile would be worked out in full under the ones over it
    #ifdef DISSOLVE
    if (uDissolve > 0.0) {
      float dn = dNoise(uv * 7.0) * 0.6 + dNoise(uv * 23.0) * 0.4;
      float edge = dn - uDissolve * 1.15;
      if (edge < 0.0) discard;
      col += uEdge * smoothstep(0.08, 0.0, edge) * step(0.001, uDissolve) * 4.0;
    }
    #endif
    // phased out: 70% grey, at 30% opacity
    float pg = dot(col, vec3(0.299, 0.587, 0.114));
    col = mix(col, vec3(pg), 0.7 * uPhase);
    alpha *= mix(1.0, 0.3, uPhase);
  }
`;
