import * as THREE from 'three';

/** Card size at scale 1 in table units (mirrors cardMesh's, defined here to avoid a circular import). */
const CARD_W = 2.5;
const CARD_H = 3.5;

/**
 * The rebuilt card's face: the art drawn with its real depth (Depth Anything V2, cached by cards/prepare.ts) so the
 * subject has relief and shifts with the angle, and the subject can pop out of the frame — the art plane lifts toward
 * the viewer along the depth, and behind it the clean plate (the art with its subject painted out) shows.
 *
 * Three textures, all at the art's own size:
 *   uArt    the card's art (a Scryfall image)
 *   uDepth  the art's depth, 0 near / 255 far (a grayscale PNG from the cache)
 *   uPlate  the clean plate: the art with the subject painted out (a webp from the cache)
 *
 * The view and light directions arrive in the card's own space (x right, y up, z out of the face), as in the shader
 * lab's cardShader.js, so tilting the card is what moves the depth and the pop-out.
 *
 * Regions are a modern frame's, measured from the top of a Scryfall "large" image (672×936).
 */

/** a modern frame's art box (x0, y0 from the top, x1, y1) */
const FRAMED_ART = [0.078, 0.112, 0.922, 0.556] as const;

const VERT = /* glsl */ `
  uniform mat3 uToCard;   // world → card space (the card's rotation, inverted)
  varying vec2 vUv;
  varying vec3 vView;     // card space, unnormalized: from the surface to the camera
  void main() {
    vUv = uv;
    vec4 world = modelMatrix * vec4(position, 1.0);
    vView = uToCard * (cameraPosition - world.xyz);
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

const FRAG = /* glsl */ `
  uniform sampler2D uArt;
  uniform sampler2D uDepth;
  uniform sampler2D uPlate;
  uniform float uHasMaps;    // 1 once the three textures are set
  uniform float uTime;
  uniform vec3 uLight;       // card space, toward the light
  uniform float uPop;         // the pop-out: 0 flat, 1 the subject fully out of the frame
  uniform float uRelief;     // how strong the depth's parallax is
  varying vec2 vUv;
  varying vec3 vView;

  const vec2 TEX = vec2(672.0, 936.0);
  const vec4 ART = vec4(${FRAMED_ART[0]}, ${FRAMED_ART[1]}, ${FRAMED_ART[2]}, ${FRAMED_ART[3]});

  float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

  // the art's depth at a point: 0 near, 255 far, read from the cached depth map
  float depthAt(vec2 uv) {
    return texture(uDepth, uv).r;
  }

  void main() {
    vec2 uv = vUv;
    vec2 t = vec2(uv.x, 1.0 - uv.y);

    // rounded corners (as the flat face's shape geometry)
    vec2 p = (uv - 0.5) * vec2(${CARD_W.toFixed(2)}, ${CARD_H.toFixed(2)});
    vec2 q = abs(p) - vec2(${(CARD_W / 2).toFixed(3)}, ${(CARD_H / 2).toFixed(3)}) + 0.13;
    float corner = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 0.13;
    if (corner > 0.0) discard;

    if (uHasMaps < 0.5) {
      // nothing prepared yet: a plain stand-in so the table still draws
      gl_FragColor = vec4(mix(vec3(0.16, 0.18, 0.24), vec3(0.42, 0.36, 0.28), uv.y), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      return;
    }

    vec3 V = normalize(vView);
    vec3 N = vec3(0.0, 0.0, 1.0);

    // the clean plate: the background with the subject painted out, shown behind the subject when it pops out
    vec3 plate = texture(uPlate, uv).rgb;
    // the art, before the depth moves it
    vec3 art = texture(uArt, uv).rgb;
    float lum = luma(art);

    // ---- the pop-out: the subject lifts out of the frame along the depth ----
    // The subject (the near part of the depth) rises toward the viewer; the background (the clean plate) stays put.
    // A point's lift is how near it is: the nearer (smaller depth), the more it rises.
    float d = depthAt(uv);                 // 0 near, 1 far
    float near = 1.0 - d;                // 1 near, 0 far
    // the subject is the near half of the depth; how much of it is "subject" is the smoothstep below
    float subject = smoothstep(0.35, 0.65, near);
    // the lift: the subject rises by uPop; the background doesn't move
    float lift = uPop * subject;
    // as the subject rises, it shifts with the view (parallax), and the clean plate shows behind its edges
    vec2 shift = -V.xy / max(V.z, 0.25) * uRelief * (1.0 - lift) * 0.045;
    vec2 artUv = uv + shift;
    vec3 base = texture(uArt, artUv).rgb;
    float baseLum = luma(base);

    // the subject's edges catch the light as it rises (a soft rim, as if it were a physical layer lifting)
    float rim = pow(1.0 - max(dot(V, N), 0.0), 2.0) * lift;
    // a faint highlight off the art's own relief as it tilts
    float spec = pow(max(dot(reflect(-uLight, N), V), 0.0), 24.0);

    vec3 col = base;
    // the clean plate shows behind the subject where it has lifted (the subject is gone, the background is there)
    col = mix(col, plate, (1.0 - subject) * lift);
    // the subject's rim light as it rises
    col += vec3(1.0, 0.95, 0.85) * spec * lift * 0.4;
    col += vec3(1.0, 0.92, 0.8) * rim * lift * 0.3;

    // dimmed as on the game's table
    col *= 0.78;

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export interface RebuiltFaceMaps {
  art: THREE.Texture;
  depth: THREE.Texture;
  plate: THREE.Texture;
}

/** A rebuilt card's face: the art with its real depth, and the subject's pop-out with the clean plate behind. */
export function rebuiltFaceMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uArt: { value: null },
      uDepth: { value: null },
      uPlate: { value: null },
      uHasMaps: { value: 0 },
      uTime: { value: 0 },
      uLight: { value: new THREE.Vector3(0.3, 0.6, 0.75).normalize() },
      uPop: { value: 0 },
      uRelief: { value: 0.45 },
      uToCard: { value: new THREE.Matrix3() },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    side: THREE.FrontSide,
  });
}