// Keeps card art on this machine, so a card seen once still shows when Scryfall is down (it was offline for
// maintenance on 2026-12-16 and every card fell back to a stand-in face).
//
// Card images and symbols (cards.scryfall.io, svgs.scryfall.io): from the cache first; fetched and kept on a miss.
// Their URLs name one version of one image, so a kept copy never goes stale.
// Scryfall's API (GET only: card lookups by name or printing, symbology, sets): from the network first, the kept copy
// when the network fails or Scryfall answers with an error. The batched lookups (a POST) are kept by the page itself
// (scene/textures.ts), since a POST can't be a cache key.

const ART = 'card-art-v1';
const API = 'scryfall-api-v1';
const IMAGE_HOSTS = new Set(['cards.scryfall.io', 'svgs.scryfall.io']);
/** past this much stored for this origin, the oldest kept images go first */
const LIMIT = 4 * 1024 ** 3;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch { return; }
  if (IMAGE_HOSTS.has(url.hostname)) e.respondWith(cacheFirst(req, url));
  else if (url.hostname === 'api.scryfall.com') e.respondWith(networkFirst(req, url));
});

/**
 * Fetched as CORS, whatever the page asked for, so the copy kept is readable (an opaque one can't go into a texture,
 * and counts for far more than its size against the storage quota). An HTTP-cache copy kept from a plain <img> can
 * refuse a CORS fetch: then past the HTTP cache.
 */
async function corsFetch(url) {
  const init = { mode: 'cors', credentials: 'omit' };
  try {
    return await fetch(url, init);
  } catch {
    return fetch(url, { ...init, cache: 'reload' });
  }
}

let puts = 0;

async function cacheFirst(req, url) {
  const cache = await caches.open(ART);
  const kept = await cache.match(url.href);
  if (kept) return kept;
  try {
    const res = await corsFetch(url.href);
    if (res.ok) {
      await cache.put(url.href, res.clone()).catch(() => {});
      if (++puts % 40 === 0) void trim();
    }
    return res;
  } catch {
    // not CORS-readable after all, or no network: as the page asked
    return fetch(req);
  }
}

async function networkFirst(req, url) {
  const cache = await caches.open(API);
  try {
    const res = await fetch(req);
    if (res.ok) {
      await cache.put(url.href, res.clone()).catch(() => {});
      return res;
    }
    // an error page (503 during maintenance): what we kept, if anything
    return (await cache.match(url.href)) ?? res;
  } catch (err) {
    const kept = await cache.match(url.href);
    if (kept) return kept;
    throw err;
  }
}

/** Over the limit: the oldest tenth of the kept images go (a cache keeps its entries in the order they were put). */
async function trim() {
  try {
    const { usage } = await navigator.storage.estimate();
    if (!usage || usage < LIMIT) return;
    const cache = await caches.open(ART);
    const keys = await cache.keys();
    for (const k of keys.slice(0, Math.ceil(keys.length / 10))) await cache.delete(k);
  } catch {
    /* nothing to do */
  }
}
