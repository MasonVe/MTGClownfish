// Card layouts, in millimetres on the real card (63 x 88; a split card is held sideways, 88 x 63), from the top left,
// x right and y down. A card is one or more panels (a split card's two halves), each a frame the shader draws from
// boxes: the coloured body, art windows (holes the art shows through), raised plates (name, type, power and
// toughness), text boxes (each with its own opacity and shade), plus the slots the words are written into. The frame,
// the art and the text all place themselves from these, so every region is exact.

export const SCENE_PER_MM = 2.5 / 63;
export const PORTRAIT = { w: 63, h: 88 };
export const LANDSCAPE = { w: 88, h: 63 };

const box = (x, y, w, h, r = 0) => ({ x, y, w, h, r });

/** which layout a face wants, from its type line and the card's layout */
export function layoutKind(card, face) {
  if (card.layout === 'split') return 'split';
  if (card.layout === 'adventure') return 'adventure';
  if (card.layout === 'saga' || /Saga/.test(face.type)) return 'saga';
  if (/Planeswalker/.test(face.type)) return 'planeswalker';
  return 'normal';
}

/**
 * The panels of one face. style: 'modern' (2015 on) or 'old' (the 1993-2003 frame); kind: layoutKind's;
 * face: the face's data (abilities and chapters are counted from its rules text).
 */
export function facePanels(kind, style, face, card) {
  if (kind === 'split') {
    // two halves, each a small portrait frame laid sideways on the card (the card's outline in each half's own space,
    // for its rounded corners)
    return card.faces.map((f, i) => ({ ...splitHalf(), at: { x: i * 44, y: 0 }, outline: box(-i * 44, 0, 88, 63, 3), data: f }));
  }
  const p = style === 'old' ? oldPanel(kind) : modernPanel(kind, face);
  return [{ ...p, at: { x: 0, y: 0 }, outline: box(0, 0, 63, 88, 3), data: face }];
}

/** the modern frame (2015 on) */
function modernPanel(kind, face) {
  const p = {
    style: 'modern', kind, w: 63, h: 88,
    body: box(2.75, 2.75, 57.5, 79.6, 1.4),
    windows: [box(5.0, 10.1, 53.0, 38.9)],
    plates: [box(4.1, 3.9, 54.8, 5.5, 1.5), box(4.1, 49.3, 54.8, 5.3, 1.5)],
    boxes: [{ ...box(5.0, 55.3, 53.0, 25.6, 0.2), a: 1, shade: 0 }],
    slots: {
      name: box(4.1, 3.9, 54.8, 5.5), type: box(4.1, 49.3, 54.8, 5.3), text: box(5.0, 55.3, 53.0, 25.6),
      pt: box(47.4, 78.8, 11.6, 5.4), info: box(4.6, 83.2, 53.8, 3.4),
    },
  };
  if (kind === 'normal' && face.power != null) p.plates.push(box(47.4, 78.8, 11.6, 5.4, 1.6));
  if (kind === 'adventure') {
    // the adventure's own page on the left of the text box, the creature's text on the right
    p.boxes = [
      { ...box(5.0, 55.3, 26.2, 25.6, 0.2), a: 1, shade: 1 },
      { ...box(31.6, 55.3, 26.4, 25.6, 0.2), a: 1, shade: 0 },
    ];
    p.slots.adventure = box(5.0, 55.3, 26.2, 25.6);
    p.slots.text = box(31.6, 55.3, 26.4, 25.6);
    if (face.power != null) p.plates.push(box(47.4, 78.8, 11.6, 5.4, 1.6));
  }
  if (kind === 'planeswalker') {
    // the art runs down behind the abilities, which sit on translucent rows; the type line lower; loyalty in its shield
    const lines = abilityLines(face.oracle);
    p.windows = [box(5.0, 10.1, 53.0, 71.0)];
    p.plates = [box(4.1, 3.9, 54.8, 5.5, 1.5), box(4.1, 50.6, 54.8, 5.0, 1.5)];
    p.slots.type = box(4.1, 50.6, 54.8, 5.0);
    const top = 56.4, bottom = 81.1, n = Math.max(1, lines.length);
    const weights = lines.map((l) => 1 + Math.min(2.2, l.text.length / 90));
    const total = weights.reduce((a, b) => a + b, 0) || 1;
    let y = top;
    p.boxes = [];
    p.slots.abilities = lines.map((l, i) => {
      const h = ((bottom - top) * weights[i]) / total;
      const b = box(5.0, y, 53.0, h, 0.2);
      p.boxes.push({ ...b, a: 0.8, shade: i % 2 });
      y += h;
      return { ...b, cost: l.cost, text: l.text };
    });
    if (!n) p.boxes = [{ ...box(5.0, top, 53.0, bottom - top, 0.2), a: 0.8, shade: 0 }];
    p.slots.text = null;
    p.slots.pt = null;
    p.slots.loyalty = box(49.0, 78.6, 10.6, 6.6);
  }
  if (kind === 'saga') {
    // chapters down the left, the art up the right, the type line at the foot
    const ch = chapterLines(face.oracle);
    p.windows = [box(31.6, 10.1, 26.4, 65.4)];
    p.plates = [box(4.1, 3.9, 54.8, 5.5, 1.5), box(4.1, 76.2, 54.8, 5.3, 1.5)];
    p.slots.type = box(4.1, 76.2, 54.8, 5.3);
    p.boxes = [{ ...box(5.0, 10.1, 26.0, 13.0, 0.2), a: 1, shade: 1 }];
    p.slots.reminder = box(5.0, 10.1, 26.0, 13.0);
    const top = 23.6, bottom = 75.5, n = Math.max(1, ch.length);
    p.slots.chapters = ch.map((c, i) => {
      const b = box(5.0, top + ((bottom - top) * i) / n, 26.0, (bottom - top) / n, 0.2);
      p.boxes.push({ ...b, a: 1, shade: 0 });
      return { ...b, marks: c.marks, text: c.text };
    });
    p.slots.text = null;
    p.slots.pt = null;
  }
  return p;
}

/** a split card's half: a small modern frame, 44 x 63 */
function splitHalf() {
  return {
    style: 'modern', kind: 'split', w: 44, h: 63,
    body: box(2.3, 2.3, 39.4, 57.1, 1.1),
    windows: [box(4.0, 8.0, 36.0, 23.6)],
    plates: [box(3.2, 3.1, 37.6, 4.3, 1.2), box(3.2, 32.2, 37.6, 4.1, 1.2)],
    boxes: [{ ...box(4.0, 37.0, 36.0, 19.8, 0.2), a: 1, shade: 0 }],
    slots: {
      name: box(3.2, 3.1, 37.6, 4.3), type: box(3.2, 32.2, 37.6, 4.1), text: box(4.0, 37.0, 36.0, 19.8),
      pt: null, info: box(3.8, 59.6, 36.4, 2.8), small: true,
    },
  };
}

/** the old frame (1993 to 2003): no plates, the name and type straight on the body, bevelled art and text box */
function oldPanel(kind) {
  return {
    style: 'old', kind: 'normal', w: 63, h: 88,
    body: box(3.3, 3.3, 56.4, 81.2, 0.8),
    windows: [box(6.4, 10.0, 50.2, 37.0)],
    plates: [],
    boxes: [{ ...box(6.4, 53.6, 50.2, 24.6, 0.0), a: 1, shade: 0 }],
    slots: {
      name: box(5.0, 4.0, 53.0, 5.4), type: box(5.0, 47.6, 53.0, 5.6), text: box(6.4, 53.6, 50.2, 24.6),
      pt: box(46.4, 78.4, 12.0, 5.2), info: box(6.0, 79.0, 40.0, 4.8), old: true,
    },
  };
}

/** a planeswalker's rules text as its loyalty abilities ("+1: ...") and static lines */
export function abilityLines(oracle) {
  return (oracle ?? '').split('\n').filter(Boolean).map((l) => {
    const m = l.match(/^([+−-]?(?:\d+|X)):\s*(.*)$/);
    return m ? { cost: m[1].replace('-', '−'), text: m[2] } : { cost: null, text: l };
  });
}

/** a saga's rules text as its reminder line and chapters ("I, II — ...") */
export function chapterLines(oracle) {
  return (oracle ?? '').split('\n').filter(Boolean).flatMap((l) => {
    const m = l.match(/^([IVX]+(?:, [IVX]+)*) — (.*)$/);
    return m ? [{ marks: m[1].split(', '), text: m[2] }] : [];
  });
}

/** a saga's reminder text (its first line, when it isn't a chapter) */
export function sagaReminder(oracle) {
  const first = (oracle ?? '').split('\n')[0] ?? '';
  return /^[IVX]+(?:, [IVX]+)* —/.test(first) ? '' : first;
}
