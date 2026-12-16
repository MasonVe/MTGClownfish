/**
 * Preparing a card's art for the rebuilt cards (from the shader lab's card builder): its depth, from Depth Anything V2
 * (depthWorker.js: WebGPU in half precision where there is one, WebAssembly otherwise), where its subject ends (a split
 * of the depth), and its clean plate (plateWorker.js: the art with the subject painted out by patch fill, for when the
 * subject pops out of the frame). Both are slow the first time and kept on this machine (IndexedDB) after, so an art
 * seen before is ready at once. Nothing here draws anything yet: it fills the cache the rebuilt cards will read.
 */

const DB = 'rebuilt-cards';
const STORE = 'results';
let dbp: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  // kept for good: the browser may otherwise clear this origin's storage to make room
  if (!dbp) void navigator.storage?.persist?.().catch(() => false);
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function store<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(r.result);
    t.onerror = () => reject(t.error);
  });
}
const get = (key: string) => store<any>('readonly', (s) => s.get(key)).catch(() => undefined);
const put = (key: string, value: unknown) => store('readwrite', (s) => s.put(value, key)).catch(() => undefined);
/** whether something is already kept, without reading it */
const has = (key: string) => store<number>('readonly', (s) => s.count(key)).then((n) => n > 0).catch(() => false);

async function toBlob(rgba: Uint8ClampedArray, w: number, h: number, type: string): Promise<Blob> {
  const c = new OffscreenCanvas(w, h);
  c.getContext('2d')!.putImageData(new ImageData(rgba, w, h), 0, 0);
  return c.convertToBlob(type === 'image/webp' ? { type, quality: 0.92 } : { type });
}
const greyRGBA = (d: Uint8Array) => {
  const px = new Uint8ClampedArray(d.length * 4);
  for (let i = 0; i < d.length; i++) { px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = d[i]; px[i * 4 + 3] = 255; }
  return px;
};
async function pixelsOf(blob: Blob): Promise<{ data: Uint8ClampedArray; w: number; h: number }> {
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0);
  return { data: g.getImageData(0, 0, bmp.width, bmp.height).data, w: bmp.width, h: bmp.height };
}

// ---- the art ----------------------------------------------------------------------------------------------------

const images = new Map<string, Promise<HTMLImageElement>>();
export function loadImage(url: string): Promise<HTMLImageElement> {
  if (!images.has(url)) {
    images.set(url, new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`image failed: ${url}`));
      img.src = url;
    }));
  }
  return images.get(url)!;
}
function pixels(img: HTMLImageElement): Uint8ClampedArray {
  const c = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height });
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0);
  return g.getImageData(0, 0, img.width, img.height).data;
}

// ---- depth ------------------------------------------------------------------------------------------------------

export interface Depth { d: Uint8Array; w: number; h: number; key: string }
type Progress = (p: { loaded: number; total: number; device: string }) => void;

const MODEL = 'small';
let depthWorker: Worker | null = null;
let nextId = 0;
const depthPending = new Map<number, { resolve: (m: any) => void; reject: (e: Error) => void }>();
let onModelProgress: Progress | null = null;
/** the model's download, as it goes (the first time only; the browser keeps it) */
export function watchModelDownload(fn: Progress | null): void { onModelProgress = fn; }

function worker(): Worker {
  if (!depthWorker) {
    depthWorker = new Worker(new URL('./depthWorker.js', import.meta.url), { type: 'module' });
    depthWorker.onmessage = (e) => {
      const m = e.data;
      if (m.progress) { onModelProgress?.(m.progress); return; }
      const p = depthPending.get(m.id);
      if (!p) return;
      depthPending.delete(m.id);
      if (m.error) p.reject(new Error(m.error)); else p.resolve(m);
    };
  }
  return depthWorker;
}

const depths = new Map<string, Promise<Depth>>();
/** The art's depth (0 near, 255 far) at its own size: kept, or worked out by the model (and kept). */
export function depthOf(url: string): Promise<Depth> {
  const key = `depth|${MODEL}|${url}`;
  if (!depths.has(key)) {
    const job = (async () => {
      const hit = await get(key);
      if (hit?.blob) {
        const p = await pixelsOf(hit.blob);
        const d = new Uint8Array(p.w * p.h);
        for (let i = 0; i < d.length; i++) d[i] = p.data[i * 4];
        return { d, w: p.w, h: p.h, key };
      }
      const img = await loadImage(url);
      const px = pixels(img);
      const m = await new Promise<any>((resolve, reject) => {
        const id = nextId++;
        depthPending.set(id, { resolve, reject });
        worker().postMessage({ id, model: MODEL, width: img.width, height: img.height, pixels: px.buffer }, [px.buffer]);
      });
      // the model's 255 is nearest: turned round to 0 near
      const d = new Uint8Array(m.depth.length);
      for (let i = 0; i < d.length; i++) d[i] = 255 - m.depth[i];
      void toBlob(greyRGBA(d), m.width, m.height, 'image/png').then((blob) => put(key, { blob, at: Date.now() }));
      return { d, w: m.width, h: m.height, key };
    })();
    job.catch(() => depths.delete(key));
    depths.set(key, job);
  }
  return depths.get(key)!;
}

/**
 * Where the subject ends: the depth that best splits the art into a near subject and a far background (Otsu's split
 * of its depth histogram), kept so the subject is 5% to 55% of the picture. As the pop-out's threshold (0..1).
 */
export function subjectThreshold(depth: Depth): number {
  const d = depth.d, n = d.length;
  const hist = new Float64Array(256);
  for (let i = 0; i < n; i++) hist[d[i]]++;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let wB = 0, sumB = 0, best = 0, split = 80;
  for (let t = 0; t < 255; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = n - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; split = t; }
  }
  let c = 0, lo = 0, hi = 255;
  const cum = new Float64Array(256);
  for (let i = 0; i < 256; i++) { c += hist[i]; cum[i] = c / n; }
  while (lo < 255 && cum[lo] < 0.05) lo++;
  while (hi > 0 && cum[hi] > 0.55) hi--;
  split = Math.min(Math.max(split, lo), Math.max(lo, hi));
  return Math.max(0.05, Math.min(0.7, split / 255 - 0.03));
}

// ---- the clean plate --------------------------------------------------------------------------------------------

let plateWorker: Worker | null = null;
let plateId = 0;
const platePending = new Map<number, (m: any) => void>();
const plateKey = (url: string, depth: Depth, thr: number) => `plate|patch|${thr.toFixed(2)}|${depth.key}|${url}`;

/** whether an art's clean plate is already kept (for its subject as found automatically) */
export async function hasPlate(url: string, depth: Depth): Promise<boolean> {
  return has(plateKey(url, depth, subjectThreshold(depth)));
}

/** The art's kept clean plate, if it's been made: its colours (webp) and its depth (png), as the cache holds them. */
export async function plateOf(url: string, depth: Depth): Promise<{ color: Blob; depth: Blob } | null> {
  const hit = await get(plateKey(url, depth, subjectThreshold(depth)));
  return hit?.color && hit?.depth ? { color: hit.color, depth: hit.depth } : null;
}

const making = new Map<string, Promise<'kept' | 'made'>>();
/** preparePlate, once at a time per art (the warm-up and a card on the table may both ask) */
export function ensurePlate(url: string, depth: Depth): Promise<'kept' | 'made'> {
  if (!making.has(url)) {
    const job = preparePlate(url, depth);
    job.catch(() => making.delete(url));
    making.set(url, job);
  }
  return making.get(url)!;
}

/** Makes and keeps the art's clean plate (patch fill behind its subject), unless it's kept already. */
export async function preparePlate(url: string, depth: Depth): Promise<'kept' | 'made'> {
  const thr = subjectThreshold(depth);
  const key = plateKey(url, depth, thr);
  if (await has(key)) return 'kept';
  plateWorker ??= (() => {
    const w = new Worker(new URL('./plateWorker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => { const p = platePending.get(e.data.id); platePending.delete(e.data.id); p?.(e.data); };
    return w;
  })();
  const img = await loadImage(url);
  const px = pixels(img);
  const m = await new Promise<any>((resolve) => {
    const id = plateId++;
    platePending.set(id, resolve);
    plateWorker!.postMessage({ id, width: img.width, height: img.height, pixels: px.buffer, depth: depth.d, dw: depth.w, dh: depth.h, threshold: thr, method: 'patch' }, [px.buffer]);
  });
  const [color, dblob] = await Promise.all([
    toBlob(new Uint8ClampedArray(m.pixels), img.width, img.height, 'image/webp'),
    toBlob(greyRGBA(new Uint8Array(m.depth)), img.width, img.height, 'image/png'),
  ]);
  await put(key, { color, depth: dblob, at: Date.now() });
  return 'made';
}
