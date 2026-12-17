import * as THREE from 'three';
import type { CardState, StackItem } from '../protocol';
import { onSettings, type Settings } from '../settings';
import { EDGE_GEO, FACE_GEO, foilMaterial } from './cardMesh';
import { OVERLAY_LAYER } from './stage';
import { CANVAS_FONT, cardBackTexture, cardFaceTexture, fit, roundRect } from './textures';
import { effectText, tidyMessage } from '../ui/stackText';
import { abilityFaceAssets, faceMaterial, releaseFace, showFace } from '../rebuilt/face';
import { SLEEVE_FOR_FINISH, sleeveMaterial } from '../rebuilt/sleeve.js';
import { CLOCK } from '../rebuilt/common.js';
import { wearsBling } from '../rebuilt/snapshot';

/**
 * An ability or trigger on the stack, as a card of its own in the stack's fan (Arena's StackMiniCDC). It looks as its
 * source does on the table: a printed source shows its printed image (its foil too), with what kind of ability this is
 * and what it does on a plate over the text box; a source wearing Card Bling is the same live 3D card, with the frame,
 * finish and art, its type line and text box carrying the ability instead.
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
  private readonly front: THREE.Mesh;
  private readonly frontMat = new THREE.MeshBasicMaterial({ map: cardBackTexture(), toneMapped: false });
  /** the ability written over the printed face (the 3D face carries it itself) */
  private readonly plate: THREE.Mesh;
  private readonly texture: THREE.CanvasTexture;
  private readonly canvas = document.createElement('canvas');
  private foil: THREE.Mesh | null = null;
  /** Card Bling's face, or its sleeve for a face-down source */
  private rebuilt: THREE.ShaderMaterial | null = null;
  private sleeve: THREE.ShaderMaterial | null = null;
  private readonly dissolve = { uDissolve: { value: 0 }, uEdge: { value: new THREE.Color() }, uPhase: { value: 0 } };
  private lookKey = '';
  private readonly unsubSettings: () => void;
  private disposed = false;

  constructor(readonly item: StackItem, private source: CardState | undefined) {
    this.canvas.width = W;
    this.canvas.height = H;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    this.draw();
    this.front = new THREE.Mesh(FACE_GEO, this.frontMat);
    this.front.position.z = 0.011;
    // (the 3D materials' shimmer runs on the one clock)
    this.front.onBeforeRender = () => { CLOCK.value = performance.now() / 1000; };
    this.plate = new THREE.Mesh(FACE_GEO, new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, depthWrite: false, toneMapped: false }));
    this.plate.position.z = 0.0118;
    this.plate.renderOrder = 2;
    const edge = new THREE.Mesh(EDGE_GEO, new THREE.MeshBasicMaterial({ color: '#0d0d10' }));
    this.meshes = [this.front, edge, this.plate];
    for (const m of this.meshes) this.add(m);
    this.unsubSettings = onSettings((st) => this.dress(st));
  }

  private add(m: THREE.Mesh): void {
    m.userData.cardId = abilityPickId(this.item.id);
    m.layers.set(OVERLAY_LAYER);
    this.root.add(m);
  }

  /** The face in the look the source wears now (by the same rules as the card on the table: CardObject.update). */
  private dress(st: Readonly<Settings>): void {
    const key = `${st.cardStyle}|${st.cardFinish}|${st.cardFrame}|${st.cardFinishOn}`;
    if (key === this.lookKey) return;
    this.lookKey = key;
    const source = this.source;
    const shown = !!source && source.visible !== false && (!source.faceDown || (!!source.peek && source.zone === 'Exile'));
    const bling = !!source && wearsBling({ ...source, visible: true, faceDown: false });
    this.front.material = this.frontMat;
    this.plate.visible = true;
    if (this.rebuilt) releaseFace(this.rebuilt);
    const foil = shown && !bling ? source!.foil : undefined;
    if (foil && !this.foil) {
      this.foil = new THREE.Mesh(FACE_GEO, foilMaterial(foil === 'etched'));
      this.foil.position.z = 0.0115;
      this.foil.renderOrder = 1;
      this.add(this.foil);
      this.meshes.push(this.foil);
    }
    if (this.foil) this.foil.visible = !!foil;
    if (!shown) {
      if (!bling) return;
      const kind = SLEEVE_FOR_FINISH[st.cardFinish];
      this.sleeve ??= sleeveMaterial(this.dissolve, kind) as THREE.ShaderMaterial;
      this.sleeve.uniforms.uKind.value = kind;
      this.sleeve.toneMapped = false;
      this.front.material = this.sleeve;
      return;
    }
    void cardFaceTexture(source!).then((tex) => {
      if (this.disposed) return;
      this.frontMat.map = tex;
      this.frontMat.needsUpdate = true;
    });
    if (!bling) return;
    void abilityFaceAssets(source!, this.kind, this.text).then((a) => {
      // (none for a token or an unusual layout: it stays printed, as its source does)
      if (!a || this.disposed || this.lookKey !== key) return;
      this.rebuilt ??= faceMaterial(this.dissolve);
      this.rebuilt.toneMapped = false;
      showFace(this.rebuilt, a, { finish: st.cardFinish, on: st.cardFinishOn, frame: st.cardFrame });
      this.front.material = this.rebuilt;
      this.plate.visible = false;
    });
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

  /** The plate over the printed card's text box (the rest of the card left to show): the kind, and what it does. */
  private draw(): void {
    const g = this.canvas.getContext('2d')!;
    g.clearRect(0, 0, W, H);
    const x = 30, y = 418, w = W - 60, h = 212;
    roundRect(g, x, y, w, h, 12);
    g.fillStyle = '#0e0c18';
    g.fill();
    g.lineWidth = 3;
    g.strokeStyle = '#a064ff';
    g.stroke();
    g.fillStyle = '#c9a8ff';
    g.font = `600 24px ${CANVAS_FONT}`;
    // (a face-down or cardless source has nothing printed to name it)
    const named = this.source && this.source.visible !== false && !this.source.faceDown;
    g.fillText(fit(g, named ? this.kind : `${this.kind} · ${this.name}`, w - 32), x + 16, y + 34);
    g.fillStyle = '#f7f2e8';
    const text = this.text || this.name;
    const th = h - 52;
    for (let size = 30; size >= 16; size -= 2) {
      g.font = `500 ${size}px ${CANVAS_FONT}`;
      const lh = Math.round(size * 1.18);
      const lines = wrapLines(g, text, w - 32);
      if (lines.length * lh <= th - 8 || size === 16) {
        const shown = lines.slice(0, Math.floor((th - 8) / lh));
        if (shown.length < lines.length) shown[shown.length - 1] = fit(g, shown[shown.length - 1] + '…', w - 32);
        shown.forEach((l, i) => g.fillText(l, x + 16, y + 46 + size + i * lh));
        break;
      }
    }
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.disposed = true;
    this.unsubSettings();
    this.root.removeFromParent();
    this.texture.dispose();
    if (this.rebuilt) releaseFace(this.rebuilt);
    // (the printed and back textures are the table's, shared: only the materials go)
    for (const m of [this.frontMat, this.rebuilt, this.sleeve]) m?.dispose();
    for (const m of this.meshes) if (m !== this.front) (m.material as THREE.Material).dispose();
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
