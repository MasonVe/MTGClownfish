// The card's words, laid out from its data: name and mana cost, type line and set symbol, rules text (fitted to its
// box, symbols inline, reminder text and ability words in italics), optional flavour, power and toughness or loyalty,
// planeswalker abilities with their loyalty costs, saga chapters, an adventure's page, and the collector line.
// Drawn onto two canvases the size of the card (the words, and the symbols in their own colours) and also recorded
// as draw operations, so sdfText.js can set the same words as glyphs that stay sharp at any size.

import { abilityLines, chapterLines, sagaReminder } from './layout.js';

/** canvas pixels per millimetre (a portrait card 756 x 1056: the game bakes the words into a texture once a card) */
export const PX = 12;

export const FONTS = {
  // the printed card's title face (Beleren, from public/fonts when it's there; theme.css) for names, type lines and
  // power/toughness, Alegreya Sans when it isn't;
  // a book face for the rules; a plain sans for the collector line
  title: '"Beleren", "Alegreya Sans", system-ui, sans-serif',
  rules: '"Crimson Text", Georgia, serif',
  info: '"Alegreya Sans", system-ui, sans-serif',
};

/** load the fonts before measuring with them */
export async function fontsReady() {
  await Promise.all([
    document.fonts.load(`700 40px ${FONTS.title}`),
    document.fonts.load(`700 40px ${FONTS.info}`),
    document.fonts.load(`400 40px ${FONTS.rules}`),
    document.fonts.load(`italic 400 40px ${FONTS.rules}`),
    document.fonts.load(`700 40px ${FONTS.rules}`),
  ]);
}

const RARITY = {
  common: ['#1a1a1a', '#1a1a1a'],
  uncommon: ['#6c7f8c', '#dfe9ef'],
  rare: ['#8c6c2a', '#f1d68b'],
  mythic: ['#b13a14', '#f7a43a'],
  special: ['#6a3d8c', '#d9a6f0'],
  bonus: ['#6a3d8c', '#d9a6f0'],
};

const css = (f) => `${f.it ? 'italic ' : ''}${f.wt ?? 400} ${f.size}px ${FONTS[f.fam ?? 'rules']}`;

/** draws words onto a canvas (offset to a panel) and records each as an operation, in the card's pixels */
class Writer {
  constructor(g) {
    this.g = g;
    this.ops = [];
    this.ox = 0;
    this.oy = 0;
  }
  measure(s, f) {
    this.g.font = css(f);
    return this.g.measureText(s).width;
  }
  /** f: { fam, wt, it, size }; o: { color, align, shadow } */
  text(s, x, y, f, o = {}) {
    const g = this.g;
    g.font = css(f);
    const w = g.measureText(s).width;
    if (o.align === 'center') x -= w / 2;
    else if (o.align === 'right') x -= w;
    if (o.shadow) {
      g.fillStyle = 'rgba(0,0,0,0.7)';
      g.fillText(s, this.ox + x + f.size * 0.04, this.oy + y + f.size * 0.05);
    }
    g.fillStyle = o.color ?? '#121010';
    g.fillText(s, this.ox + x, this.oy + y);
    this.ops.push({ s, x: this.ox + x, y: this.oy + y, f: { ...f }, color: o.color ?? '#121010', shadow: !!o.shadow });
    return w;
  }
}

/**
 * Draws a face's words. card: fetchCard's; panels: facePanels'; size: the card in mm ({ w, h }); syms: symbolImages';
 * icon: the set's symbol; opts: { flavor, inks: per panel { name, rules } colours }.
 * Returns { words, symbols, ops }.
 */
export function drawFace(card, panels, size, syms, icon, opts = {}) {
  const canvas = () => Object.assign(document.createElement('canvas'), { width: size.w * PX, height: size.h * PX });
  const c = canvas(), sc = canvas();
  const g = c.getContext('2d');
  const gs = sc.getContext('2d');
  g.textBaseline = gs.textBaseline = 'alphabetic';
  const w = new Writer(g);
  panels.forEach((p, i) => {
    w.ox = p.at.x * PX;
    w.oy = p.at.y * PX;
    gs.save();
    gs.translate(w.ox, w.oy);
    drawPanel(w, gs, card, p, syms, icon, { ...opts, ink: opts.inks?.[i] ?? {}, last: i === panels.length - 1 });
    gs.restore();
  });
  return { words: c, symbols: sc, ops: w.ops };
}

function drawPanel(w, gs, card, p, syms, icon, opts) {
  const face = p.data;
  const s = p.slots;
  const k = s.small ? 0.78 : 1;
  const nameInk = opts.ink.name ?? '#121010';
  const ruleInk = opts.ink.rules ?? '#121010';
  const shadow = !!opts.ink.shadow;
  const rulesShadow = !!opts.ink.rulesShadow;

  // ---- the name and mana cost
  nameAndCost(w, gs, syms, face.name, face.mana, s.name, k, nameInk, shadow);
  // ---- the type line and set symbol
  typeLine(w, gs, face.type, s.type, icon, card.rarity, k, nameInk, shadow);

  // ---- the text: rules (and flavour), abilities, chapters, or an adventure's page
  if (s.abilities) {
    for (const [i, a] of s.abilities.entries()) {
      // the badge wholly on the card, straddling the row's left edge (6.4 mm wide, its left edge 1.8 mm in from the
      // card's); the words start just past it
      const badgeX = Math.max(a.x, 5.0);
      const inset = a.cost ? badgeX - a.x + 4.6 : 2.0;
      if (a.cost) loyaltyBadge(gs, a.cost, badgeX * PX, (a.y + a.h / 2) * PX);
      // the last row stops short of the starting loyalty's shield
      let right = a.x + a.w - 1.2;
      if (s.loyalty && i === s.abilities.length - 1 && a.y + a.h > s.loyalty.y) right = Math.min(right, s.loyalty.x - 0.8);
      fitText(w, gs, syms, [runs(a.text, false)], [], { x: a.x + inset, y: a.y, w: right - a.x - inset, h: a.h }, { max: 2.6, pad: 0.6, ink: ruleInk, shadow: rulesShadow });
    }
  }
  if (s.chapters) {
    const rem = sagaReminder(face.oracle);
    if (rem) fitText(w, gs, syms, [runs(rem, true)], [], s.reminder, { max: 2.3, pad: 0.9, ink: ruleInk, shadow: rulesShadow });
    for (const ch of s.chapters) {
      ch.marks.forEach((m, j) => chapterBadge(gs, m, (ch.x + 0.2) * PX, (ch.y + ch.h / 2 + (j - (ch.marks.length - 1) / 2) * 5.2) * PX));
      fitText(w, gs, syms, [runs(ch.text, false)], [], { x: ch.x + 6.0, y: ch.y, w: ch.w - 6.8, h: ch.h }, { max: 2.5, pad: 0.6, ink: ruleInk, shadow: rulesShadow });
    }
  }
  if (s.adventure && card.faces[1]) {
    // the adventure's page: its own name and cost, type, then its rules
    const a = card.faces[1], b = s.adventure;
    const head = { x: b.x + 0.4, y: b.y + 0.4, w: b.w - 0.8, h: 4.0 };
    nameAndCost(w, gs, syms, a.name, a.mana, head, 0.72, ruleInk, false);
    w.text(a.type, (b.x + 1.4) * PX, (b.y + 6.6) * PX, { fam: 'title', wt: 700, size: 1.75 * PX }, { color: ruleInk });
    fitText(w, gs, syms, a.oracle.split('\n').map((l) => runs(l, false)), [], { x: b.x, y: b.y + 7.4, w: b.w, h: b.h - 7.4 }, { max: 2.4, pad: 1.0, ink: ruleInk, shadow: rulesShadow });
  }
  if (s.text) {
    const paras = face.oracle ? face.oracle.split('\n').map((l) => runs(l, false)) : [];
    const flavor = opts.flavor && face.flavor ? face.flavor.split('\n').map((l) => runs(l, true)) : [];
    fitText(w, gs, syms, paras, flavor, s.text, { max: 2.85 * k, pad: 1.4 * k, ink: ruleInk, shadow: rulesShadow });
  }

  // ---- power and toughness, or loyalty in its shield
  if (s.pt && face.power != null) {
    const size = 3.4 * PX * k;
    w.text(`${face.power}/${face.toughness}`, (s.pt.x + s.pt.w / 2) * PX, (s.pt.y + s.pt.h / 2) * PX + size * 0.34, { fam: 'title', wt: 700, size }, { align: 'center', color: opts.ink.pt ?? (s.old ? nameInk : '#121010'), shadow: opts.ink.pt ? true : s.old && shadow });
  }
  if (s.loyalty && face.loyalty != null) {
    const b = s.loyalty;
    // (the number on the shield, both on the symbols' canvas, which sits over the words)
    loyaltyShield(gs, (b.x + b.w / 2) * PX, (b.y + b.h / 2) * PX, b.w * PX, b.h * PX);
    gs.fillStyle = '#f4efe4';
    gs.font = `700 ${3.6 * PX}px ${FONTS.title}`;
    gs.textAlign = 'center';
    gs.fillText(String(face.loyalty), (b.x + b.w / 2) * PX, (b.y + b.h / 2 + 0.9) * PX);
    gs.textAlign = 'left';
  }

  // ---- the collector line and artist
  if (opts.last) {
    const i = s.info;
    const size = 1.35 * PX * k;
    const light = s.old ? nameInk : '#efe9dc';
    const rare = (card.rarity ?? 'c')[0].toUpperCase();
    if (s.old) {
      w.text(`Illus. ${face.artist}`, (i.x) * PX, (i.y + 1.6) * PX, { fam: 'rules', it: true, size: size * 1.1 }, { color: light, shadow });
      w.text('Rebuilt from card data • not an official card', i.x * PX, (i.y + 3.5) * PX, { fam: 'info', wt: 700, size: size * 0.85 }, { color: light, shadow });
    } else {
      w.text(`${card.cn ?? ''} ${rare}`, i.x * PX, (i.y + 1.2) * PX, { fam: 'info', wt: 700, size }, { color: light });
      w.text(`${(card.set ?? '').toUpperCase()} • ${(card.lang ?? 'en').toUpperCase()}`, i.x * PX, (i.y + 2.9 * k) * PX, { fam: 'info', wt: 700, size }, { color: light });
      w.text(`Illus. ${face.artist}`, (i.x + 15 * k) * PX, (i.y + 2.9 * k) * PX, { fam: 'rules', it: true, size: size * 1.05 }, { color: light });
      w.text('Rebuilt from card data • not an official card', (i.x + i.w) * PX, (i.y + 2.9 * k) * PX, { fam: 'info', wt: 700, size: size * 0.9 }, { color: 'rgba(239,233,220,0.75)', align: 'right' });
    }
  }
}

/** the name, shrunk to fit beside the mana cost (drawn right to left, each symbol with a little drop shadow) */
function nameAndCost(w, gs, syms, name, mana, n, k, ink, shadow) {
  const costSyms = mana.match(/\{[^}]+\}/g) ?? [];
  // a little larger than print: shrunk to a card in the hand, the symbols' marks must still read
  const d = Math.min(3.9 * k, n.h * 0.72) * PX;
  let x = (n.x + n.w - 1.25 * k) * PX;
  const cy = (n.y + n.h / 2) * PX;
  for (const s of [...costSyms].reverse()) {
    x -= d;
    gs.fillStyle = 'rgba(0,0,0,0.85)';
    gs.beginPath();
    gs.arc(x + d / 2 - 0.2 * PX * k, cy + 0.25 * PX * k, d / 2, 0, Math.PI * 2);
    gs.fill();
    symbol(gs, syms, s, x, cy - d / 2, d);
    x -= 0.25 * PX * k;
  }
  const nameX = (n.x + 1.7 * k) * PX;
  let size = Math.min(3.05 * k, n.h * 0.58) * PX;
  const f = { fam: 'title', wt: 700, size };
  while (w.measure(name, f) > x - nameX - 0.8 * PX && f.size > 1.2 * PX) f.size *= 0.96;
  w.text(name, nameX, cy + f.size * 0.34, f, { color: ink, shadow });
  return x;
}

function typeLine(w, gs, type, t, icon, rarity, k, ink, shadow) {
  const ty = (t.y + t.h / 2) * PX;
  let right = (t.x + t.w - 1.4 * k) * PX;
  if (icon) {
    const h = 3.6 * PX * k;
    const iw = h * (icon.width / icon.height || 1);
    const ix = right - iw;
    gs.drawImage(rarityIcon(icon, rarity, iw, h), ix, ty - h / 2);
    right = ix - 0.8 * PX;
  }
  const typeX = (t.x + 1.7 * k) * PX;
  const f = { fam: 'title', wt: 700, size: Math.min(2.6 * k, t.h * 0.52) * PX };
  while (w.measure(type, f) > right - typeX && f.size > 1.1 * PX) f.size *= 0.96;
  w.text(type, typeX, ty + f.size * 0.34, f, { color: ink, shadow });
}

/** a symbol's drawing, or (if Scryfall had none) its letters in a grey disc */
function symbol(g, syms, s, x, y, d) {
  const img = syms.get(s);
  if (img) {
    // more contrast: the dark mark on the pale disc stays dark when the card is drawn small
    g.filter = 'contrast(1.45)';
    g.drawImage(img, x, y, d, d);
    g.filter = 'none';
    return;
  }
  g.fillStyle = '#cac5c0';
  g.beginPath();
  g.arc(x + d / 2, y + d / 2, d / 2, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#111';
  g.font = `700 ${d * 0.62}px ${FONTS.title}`;
  g.textAlign = 'center';
  g.fillText(s.slice(1, -1), x + d / 2, y + d * 0.72);
  g.textAlign = 'left';
}

/** a loyalty ability's cost: a dark badge pointing up (+), down (−) or flat (0), its number in white */
function loyaltyBadge(g, cost, cx, cy) {
  const w = 6.4 * PX, h = 4.6 * PX;
  const dir = cost.startsWith('+') ? -1 : cost.startsWith('−') ? 1 : 0;
  g.save();
  g.translate(cx, cy);
  g.beginPath();
  if (dir === 0) {
    g.moveTo(-w / 2, -h / 2); g.lineTo(w / 2, -h / 2); g.lineTo(w / 2, h / 2); g.lineTo(-w / 2, h / 2);
  } else {
    // a shield with its point toward the sign
    const tip = h * 0.32 * dir;
    g.moveTo(-w / 2, -h / 2 * dir); g.lineTo(w / 2, -h / 2 * dir);
    g.lineTo(w / 2, h / 2 * dir - tip); g.lineTo(0, h / 2 * dir + tip * 0.4); g.lineTo(-w / 2, h / 2 * dir - tip);
  }
  g.closePath();
  const grad = g.createLinearGradient(0, -h / 2, 0, h / 2);
  grad.addColorStop(0, '#4a4644');
  grad.addColorStop(1, '#151313');
  g.fillStyle = grad;
  g.fill();
  g.lineWidth = 0.25 * PX;
  g.strokeStyle = '#c9c1b4';
  g.stroke();
  g.fillStyle = '#f4efe4';
  g.font = `700 ${2.6 * PX}px ${FONTS.title}`;
  g.textAlign = 'center';
  g.fillText(cost, 0, 0.9 * PX - (dir * 0.25 * PX));
  g.restore();
}

/** the starting loyalty's shield */
function loyaltyShield(g, cx, cy, w, h) {
  g.save();
  g.translate(cx, cy);
  g.beginPath();
  g.moveTo(-w / 2, -h / 2); g.lineTo(w / 2, -h / 2); g.lineTo(w / 2, h * 0.15);
  g.quadraticCurveTo(w * 0.45, h * 0.42, 0, h / 2); g.quadraticCurveTo(-w * 0.45, h * 0.42, -w / 2, h * 0.15);
  g.closePath();
  const grad = g.createLinearGradient(0, -h / 2, 0, h / 2);
  grad.addColorStop(0, '#4a4644');
  grad.addColorStop(1, '#121010');
  g.fillStyle = grad;
  g.fill();
  g.lineWidth = 0.3 * PX;
  g.strokeStyle = '#c9c1b4';
  g.stroke();
  g.restore();
}

/** a saga chapter's numeral in a dark hexagon */
function chapterBadge(g, mark, x, cy) {
  const w = 5.0 * PX, h = 4.6 * PX;
  g.save();
  g.translate(x + w / 2, cy);
  g.beginPath();
  for (let i = 0; i < 6; i++) {
    const t = (i / 6) * Math.PI * 2;
    g.lineTo(Math.cos(t) * w / 2, Math.sin(t) * h / 2);
  }
  g.closePath();
  g.fillStyle = '#1b1918';
  g.fill();
  g.lineWidth = 0.25 * PX;
  g.strokeStyle = '#bfb6a8';
  g.stroke();
  g.fillStyle = '#f4efe4';
  g.font = `700 ${2.2 * PX}px ${FONTS.rules}`;
  g.textAlign = 'center';
  g.fillText(mark, 0, 0.75 * PX);
  g.restore();
}

/** the set symbol filled with the rarity's gradient, and outlined (white for commons, black for the rest) */
function rarityIcon(icon, rarity, w, h) {
  const pad = Math.ceil(0.35 * PX);
  const make = () => Object.assign(document.createElement('canvas'), { width: Math.ceil(w) + pad * 2, height: Math.ceil(h) + pad * 2 });
  const c = make(), fill = make(), ring = make();
  const g = c.getContext('2d'), f = fill.getContext('2d'), r = ring.getContext('2d');
  f.drawImage(icon, pad, pad, w, h);
  f.globalCompositeOperation = 'source-in';
  const [a, b] = RARITY[rarity] ?? RARITY.common;
  const grad = f.createLinearGradient(0, pad, 0, pad + h);
  grad.addColorStop(0, b);
  grad.addColorStop(0.5, a);
  grad.addColorStop(1, b);
  f.fillStyle = rarity === 'common' ? a : grad;
  f.fillRect(0, 0, c.width, c.height);
  r.drawImage(icon, pad, pad, w, h);
  r.globalCompositeOperation = 'source-in';
  r.fillStyle = rarity === 'common' ? '#f2efe6' : '#0b0b0b';
  r.fillRect(0, 0, c.width, c.height);
  const o = pad * 0.55;
  for (let i = 0; i < 12; i++) {
    const t = (i / 12) * Math.PI * 2;
    g.drawImage(ring, Math.cos(t) * o, Math.sin(t) * o);
  }
  g.drawImage(fill, 0, 0);
  return c;
}

// ---- rules text -------------------------------------------------------------------------------------------------

/** one paragraph's runs: words (italic or not), symbols, spaces */
function runs(text, italicAll) {
  const out = [];
  // an ability word ("Landfall — ") at the start of a paragraph is italic
  const aw = !italicAll && text.match(/^([A-Z][\w' ]+?) — /);
  let depth = 0;
  let word = '';
  let wordIt = false;
  const push = () => { if (word) out.push({ k: 'w', t: word, it: wordIt }); word = ''; };
  for (let i = 0; i < text.length;) {
    const ch = text[i];
    const it = italicAll || depth > 0 || (aw && i < aw[1].length);
    if (ch === '{') {
      const j = text.indexOf('}', i);
      push();
      out.push({ k: 's', t: text.slice(i, j + 1) });
      i = j + 1;
      continue;
    }
    if (ch === ' ') {
      push();
      out.push({ k: ' ' });
      i++;
      continue;
    }
    if (ch === '(') depth++;
    if (!word) wordIt = it || ch === '(';
    word += ch;
    if (ch === ')') depth = Math.max(0, depth - 1);
    i++;
  }
  push();
  return out;
}

/** paragraphs (and flavour, under a fading rule) fitted to a box: as large as fits, centred if short */
function fitText(w, gs, syms, paras, flavor, b, o) {
  if (!paras.length && !flavor.length) return;
  const padX = o.pad * PX, padY = Math.min(o.pad * 0.8, b.h * 0.1) * PX;
  const left = b.x * PX + padX, width = b.w * PX - padX * 2;
  const top = b.y * PX + padY, height = b.h * PX - padY * 2;
  const space = (size) => w.measure(' ', { size });
  const lay = (size) => {
    const lh = size * 1.12, gap = size * 0.42, sym = size * 0.8;
    const lines = [];
    let y = 0;
    const flow = (pars) => {
      for (const p of pars) {
        let line = [], x = 0, pending = false;
        const flush = () => { lines.push({ y, items: line }); y += lh; line = []; x = 0; pending = false; };
        for (const r of p) {
          if (r.k === ' ') { pending = true; continue; }
          const rw = r.k === 's' ? sym + size * 0.06 : w.measure(r.t, { size, it: r.it });
          const sp = line.length && pending ? space(size) : 0;
          if (line.length && x + sp + rw > width) flush();
          const sp2 = line.length && pending ? space(size) : 0;
          line.push({ ...r, x: x + sp2 });
          x += sp2 + rw;
          pending = false;
        }
        if (line.length) flush();
        y += gap;
      }
    };
    flow(paras);
    let rule = null;
    if (flavor.length) {
      if (paras.length) { rule = y - gap * 0.5; y += gap * 0.35; }
      flow(flavor);
    }
    return { lines, h: y - gap, sym, rule };
  };
  let size = o.max * PX;
  let L = lay(size);
  while (L.h > height && size > 1.1 * PX) {
    size *= 0.96;
    L = lay(size);
  }
  const y0 = top + Math.max(0, (height - L.h) / 2);
  for (const ln of L.lines) {
    const base = y0 + ln.y + size * 0.82;
    for (const it of ln.items) {
      if (it.k === 's') symbol(gs, syms, it.t, left + it.x + size * 0.03, base - L.sym * 0.86, L.sym);
      else w.text(it.t, left + it.x, base, { size, it: it.it }, { color: o.ink, shadow: o.shadow });
    }
  }
  if (L.rule != null) {
    const g = w.g, ry = w.oy + y0 + L.rule;
    const grad = g.createLinearGradient(w.ox + left, 0, w.ox + left + width, 0);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(0.2, 'rgba(0,0,0,0.45)');
    grad.addColorStop(0.8, 'rgba(0,0,0,0.45)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(w.ox + left, ry, width, Math.max(1, 0.12 * PX));
  }
}

export { abilityLines, chapterLines };
