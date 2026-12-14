// A card's data from Scryfall (its words, colours and art crops, not its finished image), and the symbols drawn into it.

const API = 'https://api.scryfall.com';

const faceData = (f, c) => ({
  name: f.name,
  mana: f.mana_cost ?? '',
  type: f.type_line ?? c.type_line ?? '',
  oracle: f.oracle_text ?? '',
  flavor: f.flavor_text ?? '',
  power: f.power ?? null,
  toughness: f.toughness ?? null,
  loyalty: f.loyalty ?? null,
  // a face without its own colours (an adventure, a split half) takes them from its mana cost
  colors: f.colors ?? colorsOf(f.mana_cost) ?? c.colors ?? [],
  artist: f.artist ?? c.artist ?? '',
  art: f.image_uris?.art_crop ?? null,
  image: f.image_uris?.png ?? f.image_uris?.large ?? null,
});

function colorsOf(cost) {
  if (!cost) return null;
  return ['W', 'U', 'B', 'R', 'G'].filter((k) => new RegExp(`\\{[^}]*${k}[^}]*\\}`).test(cost));
}

/**
 * One card by name (fuzzy) or by set and collector number: its faces (one; a split card's two halves; an
 * adventure's creature and adventure; a double-faced card's front and back), each with its words, colours and art.
 */
export async function fetchCard(q) {
  const url = q.cn ? `${API}/cards/${q.set}/${q.cn}`
    : `${API}/cards/named?fuzzy=${encodeURIComponent(q.name)}${q.set ? `&set=${q.set}` : ''}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Scryfall: ${res.status} for ${q.name ?? ''} ${q.set ?? ''} ${q.cn ?? ''}`.trim());
  return cardFromJson(await res.json());
}

/** a card's data from Scryfall's card object (the game has it already, from its batched lookups) */
export function cardFromJson(c) {
  const faces = (c.card_faces ?? [c]).map((f) => faceData(f, c));
  // the card's own picture and art crop, for faces without their own
  for (const f of faces) {
    f.art ??= c.image_uris?.art_crop ?? null;
    f.image ??= c.image_uris?.png ?? c.image_uris?.large ?? null;
  }
  const doubleFaced = ['transform', 'modal_dfc', 'double_faced_token', 'reversible_card'].includes(c.layout);
  return {
    layout: c.layout,
    doubleFaced,
    faces,
    name: c.name,
    rarity: c.rarity,
    set: c.set,
    cn: c.collector_number,
    lang: c.lang,
    frame: c.frame,
    image: c.image_uris?.png ?? faces[0].image,
  };
}

let symbology = null;
/** Scryfall's symbol list ({T}, {W}, {2/W}, ...) and where each one's drawing is */
async function symbols() {
  if (!symbology) {
    symbology = fetch(`${API}/symbology`).then((r) => r.json()).then((j) => {
      const m = new Map();
      for (const s of j.data) m.set(s.symbol, s.svg_uri);
      return m;
    });
  }
  return symbology;
}

const imageCache = new Map();
/** an image, loaded once, CORS-clean so it can go into a texture */
export function loadImage(url) {
  if (!imageCache.has(url)) {
    imageCache.set(url, new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`image failed: ${url}`));
      img.src = url;
    }));
  }
  return imageCache.get(url);
}

/** Every symbol used in these strings ("{2}{R}", rules text), loaded, by its text ("{2}") */
export async function symbolImages(...texts) {
  const m = await symbols();
  const want = new Set();
  for (const t of texts) for (const s of t.match(/\{[^}]+\}/g) ?? []) want.add(s);
  const out = new Map();
  await Promise.all([...want].map(async (s) => {
    const url = m.get(s);
    if (!url) return;
    try { out.set(s, await loadImage(url)); } catch { /* drawn as its letters instead */ }
  }));
  return out;
}

const icons = new Map();
/** The set's symbol, black, for drawing in the rarity's colours (once per set) */
export function setIcon(set) {
  if (!icons.has(set)) {
    icons.set(set, (async () => {
      try {
        const j = await (await fetch(`${API}/sets/${set}`)).json();
        return j.icon_svg_uri ? await loadImage(j.icon_svg_uri) : null;
      } catch {
        return null;
      }
    })());
  }
  return icons.get(set);
}
