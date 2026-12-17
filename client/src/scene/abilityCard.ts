import * as THREE from 'three';
import type { CardState, StackItem } from '../protocol';
import { EDGE_GEO, FACE_GEO } from './cardMesh';
import { OVERLAY_LAYER } from './stage';
import { CANVAS_FONT, cardArtUrl, fit, frameColors, roundRect } from './textures';
import { effectText, tidyMessage } from '../ui/stackText';
import { abilityStillUrl } from '../rebuilt/snapshot';

/**
 * An ability or trigger on the stack, as a card of its own in the stack's fan (Arena's StackMiniCDC): its source's
 * name and art, what kind of ability it is, and what it does. Drawn as a card of its source's, in the look the source
 * wears (the rebuilt cards' renderer: rebuilt/snapshot.ts abilityStillUrl); until that's ready, or when the source
 * can't be drawn so (a token), a plainer face drawn here on a canvas.
 */

/** Picking an ability card reports this id (never a real card's): the Table maps it back to the stack item. */
const PICK_BASE = -1_000_000;
export function abilityPickId(itemId: number): number {
  return PICK_BASE - itemId;
}
export function abilityItemOf(pickId: number): number | null {
  return pickId <= PICK_BASE ? PICK_BASE - pickId : null;
}

const W = 488;
const H = 680;

export class AbilityCard {
  readonly root = new THREE.Group();
  readonly meshes: THREE.Mesh[];
  private readonly texture: THREE.CanvasTexture;
  private readonly canvas = document.createElement('canvas');
  private art: HTMLImageElement | null = null;
  /** the face drawn as a card of its source's, once it's ready */
  private still: THREE.Texture | null = null;
  private disposed = false;

  constructor(readonly item: StackItem, private source: CardState | undefined) {
    this.canvas.width = W;
    this.canvas.height = H;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    this.draw();
    const frontMat = new THREE.MeshBasicMaterial({ map: this.texture, toneMapped: false });
    const front = new THREE.Mesh(FACE_GEO, frontMat);
    front.position.z = 0.011;
    const edge = new THREE.Mesh(EDGE_GEO, new THREE.MeshBasicMaterial({ color: '#0d0d10' }));
    this.meshes = [front, edge];
    for (const m of this.meshes) {
      m.userData.cardId = abilityPickId(item.id);
      m.layers.set(OVERLAY_LAYER);
      this.root.add(m);
    }
    // as a card of its source's, in the look the source wears
    if (source?.visible !== false && source) {
      void abilityStillUrl(source, this.kind, this.text).then((url) => {
        if (!url || this.disposed) return;
        const img = new Image();
        img.onload = () => {
          if (this.disposed) return;
          const t = new THREE.Texture(img);
          t.colorSpace = THREE.SRGBColorSpace;
          t.anisotropy = 8;
          t.needsUpdate = true;
          this.still = t;
          frontMat.map = t;
          // (its corners are rounded in the picture itself)
          frontMat.alphaTest = 0.5;
          frontMat.needsUpdate = true;
        };
        img.src = url;
      });
    }
    if (source?.visible !== false && source) {
      void cardArtUrl(source).then((url) => {
        if (!url || this.disposed) return;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          if (this.disposed) return;
          this.art = img;
          this.draw();
        };
        img.src = url;
      });
    }
  }

  /** The source's name as it reads on the stack ("Llanowar Elves", or the start of Forge's text). */
  get name(): string {
    return this.source?.name ?? this.item.text.split(' - ')[0] ?? 'Ability';
  }

  get kind(): string {
    return this.item.trigger ? 'Triggered ability' : 'Activated ability';
  }

  get text(): string {
    return effectText(tidyMessage(this.item.text), this.source?.name ?? '');
  }

  private draw(): void {
    const g = this.canvas.getContext('2d')!;
    g.clearRect(0, 0, W, H);
    const [light, dark] = frameColors(this.source?.colors);
    roundRect(g, 0, 0, W, H, 26);
    g.fillStyle = '#111';
    g.fill();
    const grad = g.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, light);
    grad.addColorStop(1, dark);
    roundRect(g, 14, 14, W - 28, H - 28, 16);
    g.fillStyle = grad;
    g.fill();
    // the art, shorter than a card's: an ability is mostly its words
    const ax = 34, ay = 84, aw = W - 68, ah = 220;
    g.save();
    g.beginPath();
    g.rect(ax, ay, aw, ah);
    g.clip();
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.fillRect(ax, ay, aw, ah);
    if (this.art) {
      const img = this.art;
      const s = Math.max(aw / img.width, ah / img.height);
      g.drawImage(img, ax + (aw - img.width * s) / 2, ay + (ah - img.height * s) / 2, img.width * s, img.height * s);
    }
    g.restore();
    // name and kind
    g.fillStyle = 'rgba(245,240,225,0.94)';
    roundRect(g, 26, 28, W - 52, 46, 10);
    g.fill();
    g.fillStyle = '#111';
    g.font = `600 26px ${CANVAS_FONT}`;
    g.fillText(fit(g, this.name, W - 90), 40, 60);
    g.fillStyle = 'rgba(245,240,225,0.94)';
    roundRect(g, 26, 314, W - 52, 40, 10);
    g.fill();
    g.fillStyle = '#111';
    g.font = `600 20px ${CANVAS_FONT}`;
    g.fillText(this.kind, 40, 341);
    // what it does, as large as fits
    const tx = 34, ty = 364, tw = W - 68, th = H - 364 - 34;
    g.fillStyle = 'rgba(250,247,238,0.96)';
    g.fillRect(tx, ty, tw, th);
    g.fillStyle = '#1d1d1d';
    const text = this.text || this.name;
    for (let size = 26; size >= 14; size -= 2) {
      g.font = `500 ${size}px ${CANVAS_FONT}`;
      const lh = Math.round(size * 1.22);
      const lines = wrapLines(g, text, tw - 28);
      if (lines.length * lh <= th - 20 || size === 14) {
        const shown = lines.slice(0, Math.floor((th - 20) / lh));
        if (shown.length < lines.length) shown[shown.length - 1] = fit(g, shown[shown.length - 1] + '…', tw - 28);
        shown.forEach((l, i) => g.fillText(l, tx + 14, ty + 12 + size + i * lh));
        break;
      }
    }
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.disposed = true;
    this.root.removeFromParent();
    this.texture.dispose();
    this.still?.dispose();
    for (const m of this.meshes) (m.material as THREE.Material).dispose();
  }
}

function wrapLines(g: CanvasRenderingContext2D, text: string, max: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const w of text.split(/\s+/)) {
    const test = line ? `${line} ${w}` : w;
    if (g.measureText(test).width > max && line) {
      out.push(line);
      line = w;
    } else line = test;
  }
  if (line) out.push(line);
  return out;
}
