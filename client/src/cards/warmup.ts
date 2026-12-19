/**
 * Warming up a game's art for the rebuilt cards while the table loads: every card in the decks this player may know
 * (their own, and the computer's; the bridge never sends another person's), in the order they're likely to be seen,
 * gets its depth and its clean plate (prepare.ts). The loading screen holds until the depth is done and the most
 * likely plates are made, up to a cap (30 s in all), then the game starts and the rest carries on in the background. Everything
 * done is kept on this machine, so each session's hold is shorter than the last: a deck played before holds for a
 * moment at most.
 *
 * The order: commanders first (always on the table), your own first of all; then the spells, cheapest and most
 * copied first (what the opening turns bring), yours a little ahead; lands last. Depth for all of it comes first (it's
 * quick, about 60 ms an art on WebGPU), then the plates (about 0.7 s each, on the CPU in a worker).
 */

import type { CardState } from '../protocol';
import { cardArtUrl } from '../scene/textures';
import { settings } from '../settings';
import { depthOf, ensurePlate, hasPlate, watchModelDownload } from './prepare';

export interface ArtCard { name: string; set?: string; cn?: string; n: number; mv: number; land: boolean; commander?: boolean }
export interface ArtDeck { own: boolean; cards: ArtCard[] }

/** how long the loading screen may hold in all (the rest carries on in the background) */
const HOLD_CAP_MS = 30000;
/** unless the depth isn't done by then: it may hold this long for it (a first run's model download included) */
const DEPTH_CAP_MS = 60000;

export interface Status { stage: string; done: number; total: number }

interface Item { card: ArtCard; own: boolean; rank: number; url?: string | null }

let current: { items: Item[]; depthDone: Promise<void>; platesDone: Promise<void>; status: Status; skip: () => void; stopped: boolean; holdSkipped: boolean } | null = null;

function rank(c: ArtCard, own: boolean): number {
  if (c.commander) return own ? 0 : 1;
  if (c.land) return own ? 900 : 950;
  // cheaper and more copied first; your own half a step ahead
  return 10 + c.mv * 10 - Math.min(c.n, 4) * 2.5 - (own ? 5 : 0);
}

/**
 * Starts preparing a deck's art before any game: as soon as it's pasted or picked for your seat, so by the time the
 * table loads it's kept already and the loading screen doesn't hold for it. A game's own warm-up takes over from this
 * one (an art half done carries on: prepare.ts makes each one once).
 */
export function prepareAhead(deck: ArtDeck): void {
  startWarmUp([deck]);
  if (import.meta.env.DEV) (window as unknown as { __ahead: unknown }).__ahead = { cards: deck.cards.length, status: current?.status };
}

/** Starts preparing this game's art (from the starting message's decklists). */
export function startWarmUp(decks: ArtDeck[] | undefined): void {
  if (current) current.stopped = true;
  if (!decks?.length) { current = null; return; }
  const seen = new Set<string>();
  const items: Item[] = [];
  for (const d of decks) for (const c of d.cards) {
    if (seen.has(c.name)) continue;
    seen.add(c.name);
    items.push({ card: c, own: d.own, rank: rank(c, d.own) });
  }
  items.sort((a, b) => a.rank - b.rank);
  const status: Status = { stage: 'Finding the art', done: 0, total: items.length };
  const job = { items, status, stopped: false, holdSkipped: false, skip: () => { job.holdSkipped = true; } } as NonNullable<typeof current>;
  current = job;
  let stageBefore = '';
  watchModelDownload((p) => {
    if (job.stopped) return;
    if (!status.stage.startsWith('Fetching')) stageBefore = status.stage;
    // (while it downloads; then back to what was happening)
    status.stage = p.loaded < p.total ? `Fetching the depth model (${p.device}, once): ${(p.loaded / 1e6).toFixed(0)} of ${(p.total / 1e6).toFixed(0)} MB` : stageBefore || 'Reading the art’s depth';
  });
  // the art: where each card's art crop is (resolved in Scryfall batches, as the table's cards are)
  const urls = Promise.all(items.map(async (it) => {
    it.url = await cardArtUrl({ name: it.card.name, set: it.card.set, cn: it.card.cn } as unknown as CardState).catch(() => null);
  }));
  // depth for everything, in order, then the plates, in order
  job.depthDone = urls.then(async () => {
    status.stage = 'Reading the art’s depth';
    status.done = 0;
    for (const it of items) {
      if (job.stopped) return;
      if (it.url) await depthOf(it.url).catch(() => null);
      status.done++;
    }
  });
  job.platesDone = job.depthDone.then(async () => {
    // only a bordered card's subject pops out of its frame, so only it needs the clean plate behind
    if (settings.cardFrame !== 'bordered') {
      status.stage = 'Ready';
      return;
    }
    status.stage = 'Painting in behind the subjects';
    status.done = 0;
    for (const it of items) {
      if (job.stopped) return;
      if (it.url) {
        const depth = await depthOf(it.url).catch(() => null);
        if (depth) await ensurePlate(it.url, depth).catch(() => null);
      }
      status.done++;
    }
    status.stage = 'Ready';
  });
}

/**
 * Holds (the loading screen up) until this game's art is ready enough: the depth all done and the plates done or the
 * cap reached (or skipped). onStatus is called as it goes, for the loading screen. Resolves at once when nothing is
 * being prepared, or when everything was kept from before.
 */
export async function holdForWarmUp(onStatus: (s: Status) => void, skip?: (fn: () => void) => void): Promise<void> {
  const job = current;
  if (!job) return;
  skip?.(() => job.skip());
  let depthDone = false, platesDone = false;
  void job.depthDone.then(() => (depthDone = true));
  void job.platesDone.then(() => (platesDone = true));
  const start = performance.now();
  await new Promise<void>((resolve) => {
    const t = window.setInterval(() => {
      onStatus(job.status);
      const now = performance.now();
      const ready = job.holdSkipped || platesDone
        || (depthDone && now - start > HOLD_CAP_MS)
        // (the depth itself capped too: a first run's model download on a slow connection mustn't hold forever)
        || (!depthDone && now - start > DEPTH_CAP_MS);
      if (ready) { clearInterval(t); resolve(); }
    }, 120);
  });
}

/** how much is still being prepared in the background (for a quiet note in the game, if wanted) */
export function warmUpStatus(): Status | null {
  return current && current.status.stage !== 'Ready' ? { ...current.status } : null;
}

/** whether an art's plate is ready (for the rebuilt cards, later) */
export async function plateReady(url: string): Promise<boolean> {
  const depth = await depthOf(url).catch(() => null);
  return depth ? hasPlate(url, depth) : false;
}

