/**
 * Stills of your 3D cards (Card Bling), for the places the game shows a card as a picture rather than on the table:
 * the hover zoom, the Stack, the card browser's thumbnails, the header of what's asking a question. Each is the
 * rebuilt face drawn once, straight on, by the table's own renderer into a render target (672 × 936, Scryfall's
 * "large"), its depth and clean plate waited for a moment so the subject pops out of the frame in it too, then kept
 * as an image URL for that face and look.
 *
 * previewUrl is what the HUD asks for: the still for a card that wears Card Bling, Scryfall's image for any other.
 */

import * as THREE from 'three';
import type { CardState } from '../protocol';
import { settings } from '../settings';
import { cardImageUrl, cardZoomUrl, setOfflineFace } from '../scene/textures';
import { BLING_OWNER } from './common.js';
import { abilityFaceAssets, faceAssets, faceMaterial, showFace, type FaceAssets, type Look } from './face';

const W = 672;
const H = 936;
/** the card's corner radius in pixels (3 mm of 63) */
const R = Math.round((W * 3) / 63);

let renderer: THREE.WebGLRenderer | null = null;
export function setSnapshotRenderer(r: THREE.WebGLRenderer): void {
  renderer = r;
}

let rig: { rt: THREE.WebGLRenderTarget; scene: THREE.Scene; cam: THREE.OrthographicCamera; mat: THREE.ShaderMaterial } | null = null;
function makeRig() {
  const rt = new THREE.WebGLRenderTarget(W, H, { colorSpace: THREE.SRGBColorSpace });
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-1.25, 1.25, 1.75, -1.75, 0.1, 50);
  cam.position.set(0, 0, 10);
  const mat = faceMaterial({ uDissolve: { value: 0 }, uEdge: { value: new THREE.Color() }, uPhase: { value: 0 } });
  mat.toneMapped = false;
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2.5, 3.5), mat));
  return { rt, scene, cam, mat };
}

/** whether a card wears Card Bling (3D cards, and it's yours) */
export function wearsBling(card: CardState): boolean {
  return settings.cardStyle === '3d' && card.owner != null && card.owner === BLING_OWNER.id && card.visible && !card.faceDown;
}

const stills = new Map<string, Promise<string | null>>();

/** The still of a card's 3D face in the current look (null: it has none; it stays printed). */
export function stillUrl(card: CardState): Promise<string | null> {
  const look: Look = { finish: settings.cardFinish, on: settings.cardFinishOn, frame: settings.cardFrame };
  return still(card, look);
}

/**
 * A card Scryfall has no art for (never seen here, and Scryfall down) drawn as the rebuilt cards draw it, plainly (no
 * finish), from the game's own card data: a proper frame with its name, cost, type and words, only the picture missing.
 */
setOfflineFace((card) => still(card, { finish: 'none', on: 'card', frame: 'bordered' }));

function still(card: CardState, look: Look): Promise<string | null> {
  const key = `${card.set ?? ''}|${card.cn ?? ''}|${card.name}|${look.finish}|${look.on}|${look.frame}`;
  return render(key, card.name, () => faceAssets(card), look);
}

/**
 * An ability or trigger on the stack as a card of its source's, in the look its source wears: the player's Card Bling
 * when the source wears it, a plain printed frame otherwise (null: the source can't be drawn so).
 */
export function abilityStillUrl(source: CardState, kind: string, text: string): Promise<string | null> {
  const look: Look = wearsBling(source) ? { finish: settings.cardFinish, on: settings.cardFinishOn, frame: settings.cardFrame } : { finish: 'none', on: 'card', frame: 'bordered' };
  const key = `ability|${source.set ?? ''}|${source.cn ?? ''}|${source.name}|${kind}|${text}|${look.finish}|${look.on}|${look.frame}`;
  return render(key, source.name, () => abilityFaceAssets(source, kind, text), look);
}

function render(key: string, name: string | undefined, assets: () => Promise<FaceAssets | null>, look: Look): Promise<string | null> {
  if (!stills.has(key)) {
    const card = { name };
    const job = (async () => {
      const a = await assets();
      if (!a || !renderer) return null;
      // its depth and plate, if they come soon (a card seen before has them at once)
      await Promise.race([a.ready, new Promise((r) => setTimeout(r, 4000))]);
      rig ??= makeRig();
      const { rt, scene, cam, mat } = rig;
      showFace(mat, a, look);
      const r = renderer;
      const prevTarget = r.getRenderTarget();
      const prevColor = r.getClearColor(new THREE.Color());
      const prevAlpha = r.getClearAlpha();
      r.setRenderTarget(rt);
      r.setClearColor(0x000000, 0);
      r.clear();
      r.render(scene, cam);
      const px = new Uint8Array(W * H * 4);
      r.readRenderTargetPixels(rt, 0, 0, W, H, px);
      r.setRenderTarget(prevTarget);
      r.setClearColor(prevColor, prevAlpha);
      // the render target's first row is the bottom: turned over into a canvas, its corners rounded
      const c = Object.assign(document.createElement('canvas'), { width: W, height: H });
      const g = c.getContext('2d')!;
      const img = g.createImageData(W, H);
      for (let y = 0; y < H; y++) img.data.set(px.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);
      const tmp = Object.assign(document.createElement('canvas'), { width: W, height: H });
      tmp.getContext('2d')!.putImageData(img, 0, 0);
      g.beginPath();
      g.roundRect(0, 0, W, H, R);
      g.clip();
      g.drawImage(tmp, 0, 0);
      const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/webp', 0.92));
      return blob ? URL.createObjectURL(blob) : null;
    })().catch((e) => {
      console.warn('card still', card.name, e);
      return null;
    });
    stills.set(key, job);
  }
  return stills.get(key)!;
}

/**
 * The picture the HUD shows for a card: the still of its 3D face when it wears Card Bling, else Scryfall's image
 * (size: 'large' for the zoom and thumbnails, 'normal' for the Stack and the like).
 */
export async function previewUrl(card: CardState, size: 'large' | 'normal'): Promise<string | null> {
  if (wearsBling(card)) {
    const still = await stillUrl(card);
    if (still) return still;
  }
  return size === 'large' ? cardZoomUrl(card) : cardImageUrl(card);
}
