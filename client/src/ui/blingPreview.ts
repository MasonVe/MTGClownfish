/**
 * Card Bling's example card: one card shown the way the current choices would show yours. Printed is Scryfall's
 * image; 3D is the rebuilt face, live, in a small renderer of its own, turning toward the pointer (or swaying on its
 * own) so the finish catches the light and the art shows its depth.
 */

import * as THREE from 'three';
import type { CardState } from '../protocol';
import { faceAssets, faceMaterial, releaseFace, showFace } from '../rebuilt/face';
import { CLOCK } from '../rebuilt/common.js';
import { cardImageUrl } from '../scene/textures';
import { onSettings } from '../settings';

const EXAMPLE: CardState = { id: -1, owner: null, controller: null, zone: null, tapped: false, visible: true, name: "Atraxa, Praetors' Voice" };

/** a card with rounded corners, its texture coordinates running 0 to 1 across it */
function cardGeometry(w: number, h: number, r: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y).quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r).quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h).quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r).quadraticCurveTo(x, y, x + r, y);
  const g = new THREE.ShapeGeometry(s, 6);
  const p = g.getAttribute('position');
  const uv = g.getAttribute('uv');
  for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) - x) / w, (p.getY(i) - y) / h);
  return g;
}

export function blingPreview(): { el: HTMLElement; dispose: () => void } {
  const el = document.createElement('div');
  el.className = 'bling-preview';
  const printed = document.createElement('img');
  printed.alt = `${EXAMPLE.name}, printed`;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-label', `${EXAMPLE.name}, 3D`);
  const note = document.createElement('div');
  note.className = 'settings-hint bling-preview-note';
  el.append(printed, canvas, note);
  void cardImageUrl(EXAMPLE).then((url) => {
    if (url) printed.src = url;
  });

  let renderer: THREE.WebGLRenderer | null = null;
  let material: THREE.ShaderMaterial | null = null;
  let frame = 0;
  let disposed = false;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(24, 5 / 7, 0.1, 50);
  camera.position.z = 9.4;
  const geometry = cardGeometry(2.5, 3.5, 0.12);
  const mesh = new THREE.Mesh(geometry);
  scene.add(mesh);

  const pointer = new THREE.Vector2();
  let over = false;
  canvas.onpointermove = (e) => {
    const b = canvas.getBoundingClientRect();
    pointer.set(((e.clientX - b.left) / b.width) * 2 - 1, ((e.clientY - b.top) / b.height) * 2 - 1);
    over = true;
  };
  canvas.onpointerleave = () => (over = false);
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const tick = () => {
    frame = requestAnimationFrame(tick);
    const t = performance.now() / 1000;
    CLOCK.value = t;
    const x = over ? pointer.x : still ? 0 : Math.sin(t * 0.7) * 0.7;
    const y = over ? pointer.y : still ? 0 : Math.sin(t * 0.47) * 0.45;
    mesh.rotation.y += (x * 0.32 - mesh.rotation.y) * 0.08;
    mesh.rotation.x += (y * 0.24 - mesh.rotation.x) * 0.08;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!renderer || !material || !w) return;
    const ratio = renderer.getPixelRatio();
    if (canvas.width !== Math.floor(w * ratio) || canvas.height !== Math.floor(h * ratio)) renderer.setSize(w, h, false);
    renderer.render(scene, camera);
  };

  const unsubscribe = onSettings((s) => {
    const three = s.cardStyle === '3d';
    printed.hidden = three;
    canvas.hidden = !three;
    cancelAnimationFrame(frame);
    note.textContent = '';
    if (!three) return;
    if (!renderer) {
      renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    }
    note.textContent = 'Loading the example\u2026';
    void faceAssets(EXAMPLE).then((a) => {
      if (disposed) return;
      if (!a) {
        note.textContent = 'The example card couldn\u2019t be loaded.';
        return;
      }
      if (!material) {
        material = faceMaterial({ uDissolve: { value: 0 }, uEdge: { value: new THREE.Color() }, uPhase: { value: 0 } });
        material.toneMapped = false;
        mesh.material = material;
      }
      showFace(material, a, { finish: s.cardFinish, on: s.cardFinishOn, frame: s.cardFrame });
      note.textContent = a.depth ? 'Move the pointer over it to tilt it.' : 'Working out the art\u2019s depth\u2026';
      void a.ready.then(() => (note.textContent = 'Move the pointer over it to tilt it.'));
    });
    tick();
  });

  return {
    el,
    dispose: () => {
      disposed = true;
      unsubscribe();
      cancelAnimationFrame(frame);
      if (material) releaseFace(material);
      material?.dispose();
      geometry.dispose();
      renderer?.dispose();
      renderer?.forceContextLoss();
    },
  };
}
