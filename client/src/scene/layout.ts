import * as THREE from 'three';
import type { CardState, GameState, PlayerState, StackItem } from '../protocol';
import { CARD_H, CARD_W } from './cardMesh';
import { MUTATE_PEEK } from './cardStatus';

/**
 * Where every visible card should be. Battlefield geometry follows Arena's BattlefieldCardHolder regions
 * and hand geometry its fan settings (docs/arena-reference.md); everything here is our own implementation.
 */

export type Space = 'table' | 'rig';

export interface Placement {
  space: Space;
  pos: THREE.Vector3;
  rot: THREE.Euler;
  scale: number;
  faceUp: boolean;
  /** draw order hint inside piles and hands */
  order: number;
}

interface Rect {
  x: number;
  z: number;
  w: number;
  h: number;
}

interface RegionSpec {
  rect: Rect;
  /** the largest a card here is drawn (before BOARD_SCALE); a crowded row shrinks below it to fit */
  max: number;
  /** space between columns at full size; it shrinks with the cards */
  gutter: number;
}

// Local-seat regions, table units. "z" grows toward the local player.
const LOCAL_REGIONS = {
  creatures: { rect: { x: -21, z: 0, w: 42, h: 5 }, max: 1.2, gutter: 0.5 },
  lands: { rect: { x: 1.5, z: 5.5, w: 19.5, h: 4.5 }, max: 0.9, gutter: 0.45 },
  other: { rect: { x: -21, z: 5.5, w: 19.5, h: 4.5 }, max: 0.9, gutter: 0.45 },
} satisfies Record<string, RegionSpec>;

const OPP_REGIONS = {
  creatures: { rect: { x: -21, z: -7.5, w: 42, h: 5 }, max: 1.2, gutter: 0.5 },
  lands: { rect: { x: 1.5, z: -12, w: 19.5, h: 4.5 }, max: 0.9, gutter: 0.45 },
  other: { rect: { x: -21, z: -12, w: 19.5, h: 4.5 }, max: 0.9, gutter: 0.45 },
} satisfies Record<string, RegionSpec>;

type Regions = typeof LOCAL_REGIONS;

/**
 * How far each attachment pokes out above the card it's on, in card units (a card is 3.5 tall): its name bar and
 * a margin to point at (to move an Equipment, say); one with counters or a P/T shows its badge in that strip too
 * (the card moves it up there, see CardObject.setBadgeTop), so it pokes out further.
 */
const ATTACH_PEEK = 0.66;
const ATTACH_PEEK_BADGE = 1.3;

/** Whether an attachment shows a badge (counters, P/T, loyalty), and so pokes out far enough to show it. */
export function attachmentHasBadge(c: CardState | undefined): boolean {
  if (!c) return false;
  return !!c.creature || !!c.planeswalker || Object.values(c.counters ?? {}).some((n) => n > 0);
}
function attachPeek(c: CardState | undefined): number {
  return attachmentHasBadge(c) ? ATTACH_PEEK_BADGE : ATTACH_PEEK;
}

/** permanents on the battlefield drawn 32% larger than the region sizes above (10%, then 20% more) */
const BOARD_SCALE = 1.32;

/**
 * A second, smaller hand just below your mat (between it and your hand): cards you may play from exile, wherever
 * their owner's exile is (Tinybones' stash, impulse draw). Ones you can't play right now are shown dimmed.
 */
const EXILE_STRIP = { x: -19.5, z: 10.9, w: 40.5, h: 5.3, scale: 1.5, gutter: 0.5 };

/**
 * Exiled cards with a hit counter (Mari, the Killing Quill; Etrata, the Silencer) gather in the middle of the table,
 * out of their owners' exile piles, so everyone can see at a glance what's there to be cashed in: grouped by owner
 * (Mari's Assassins take a counter off a card the damaged player owns; Etrata counts three per owner), in a row
 * across the gap between a duel's mats or the open middle of a table of three or four. A card whose counter is taken
 * off goes back to its pile.
 */
const HIT_ROW = { duelScale: 0.72, mpScale: 0.85, gutter: 0.25, groupGap: 0.8, maxW: 30, labelW: 4.6 };

/** How many hit counters a card has (Forge names the counter "Hit"). */
export function hitCounters(c: CardState | undefined): number {
  return c?.counters?.Hit ?? c?.counters?.HIT ?? 0;
}

/** The exiled cards with hit counters, grouped by owner (in seat order, you first). */
export function hitCounterGroups(state: GameState, localId: number): { owner: PlayerState; ids: number[] }[] {
  const seats = seatsFor(state, localId);
  const exiled = state.players.flatMap((p) => p.zones.Exile).filter((id) => hitCounters(state.cards[id]) > 0);
  if (!exiled.length) return [];
  const groups: { owner: PlayerState; ids: number[] }[] = [];
  for (const seat of seats) {
    const ids = exiled.filter((id) => state.cards[id]?.owner === seat.player.id);
    if (ids.length) groups.push({ owner: seat.player, ids });
  }
  // an owner who has left the table still has cards there
  const placed = new Set(groups.flatMap((g) => g.ids));
  for (const p of state.players) {
    const ids = exiled.filter((id) => !placed.has(id) && state.cards[id]?.owner === p.id);
    if (ids.length) groups.push({ owner: p, ids });
  }
  return groups;
}

/**
 * Where each hit-counter card lies (its centre), and each owner group's label point (above its first card's top
 * left corner): one row centred in the table's middle, overlapping like a fanned row when it's too long.
 */
export function hitCounterRow(state: GameState, localId: number): {
  cards: Map<number, THREE.Vector3>;
  labels: { owner: PlayerState; count: number; at: THREE.Vector3 }[];
  scale: number;
} {
  const groups = hitCounterGroups(state, localId);
  const cards = new Map<number, THREE.Vector3>();
  const labels: { owner: PlayerState; count: number; at: THREE.Vector3 }[] = [];
  if (!groups.length) return { cards, labels, scale: 1 };
  const duel = seatsFor(state, localId).length <= 2;
  const centre = duel ? DUEL_CIRCLE : TABLE_CIRCLE;
  const scale = duel ? HIT_ROW.duelScale : HIT_ROW.mpScale;
  const w = CARD_W * scale;
  const n = groups.reduce((a, g) => a + g.ids.length, 0);
  const gaps = (groups.length - 1) * HIT_ROW.groupGap;
  const natural = n * w + (n - 1) * HIT_ROW.gutter + gaps;
  // too many for the row: the cards overlap (each group still starts clear of the last)
  const step = natural > HIT_ROW.maxW ? Math.max(0.35, (HIT_ROW.maxW - w - gaps) / Math.max(1, n - 1)) : w + HIT_ROW.gutter;
  // each group at least as wide as its label, so the labels never run into each other
  const widths = groups.map((g) => Math.max(step * (g.ids.length - 1) + w, groups.length > 1 ? HIT_ROW.labelW : 0));
  const total = widths.reduce((a, b) => a + b, 0) + gaps;
  let left = centre.x - total / 2;
  let i = 0;
  groups.forEach((g, gi) => {
    labels.push({ owner: g.owner, count: g.ids.length, at: new THREE.Vector3(left, 0, centre.z - (CARD_H * scale) / 2 - 0.12) });
    g.ids.forEach((id, k) => {
      cards.set(id, new THREE.Vector3(left + w / 2 + step * k, 0.05 + i * 0.004, centre.z));
      i++;
    });
    left += widths[gi] + HIT_ROW.groupGap;
  });
  return { cards, labels, scale };
}

/** Pile anchors per seat (graveyard, exile, library, command). */
const LOCAL_PILES = {
  library: new THREE.Vector3(23.4, 0, 6.6),
  graveyard: new THREE.Vector3(23.4, 0, 2.4),
  exile: new THREE.Vector3(-23.6, 0, 2.6),
  command: new THREE.Vector3(-23.6, 0, 7.6),
};
const OPP_PILES = {
  library: new THREE.Vector3(22.4, 0, -10.8),
  graveyard: new THREE.Vector3(22.4, 0, -6.9),
  exile: new THREE.Vector3(-22.6, 0, -5.4),
  command: new THREE.Vector3(-22.6, 0, -9.8),
};

// Hand fan (desktop 16:9 expanded layout) in camera space.
export const HAND = {
  distance: 26,
  // cards 15% larger than they were (0.98): the fan widens with them (radius), a full hand spans no wider
  // than before (fitAngle, or it would reach the command slot), and as much more of each card shows (baseY)
  baseY: -7.04,
  radius: 51.75,
  fitAngle: 18.75,
  maxDelta: 3.6,
  scale: 1.13,
  overlapTilt: -7,
  hoverScale: 1.5,
  /** half the visible height at the hand's distance (34° FOV): the popped card stops just inside the screen */
  screenHalfH: Math.tan(THREE.MathUtils.degToRad(17)) * 26,
};

/** The angle a full hand spans here: HAND.fitAngle, or less where the prompt's buttons leave it less room. */
let handFit = HAND.fitAngle;

/**
 * Keep the hand clear of the buttons at the lower right. room: how far right of the middle it may reach, as a share of
 * half the window's width; the cards overlap more to fit. A near-square window (an open foldable) needs it: the hand
 * takes the same share of the height, so more of the width. True when it changed.
 */
export function fitHand(room: number, fovDeg: number, aspect: number): boolean {
  const reach = room * Math.tan(THREE.MathUtils.degToRad(fovDeg / 2)) * HAND.distance * aspect - (CARD_W * HAND.scale) / 2;
  const angle = 2 * THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(reach / HAND.radius, 0, 1)));
  const next = THREE.MathUtils.clamp(angle, 8, HAND.fitAngle);
  const changed = Math.abs(next - handFit) > 0.01;
  handFit = next;
  return changed;
}

/** How far a hovered hand card rises: enough to show the whole card, no further. */
const HOVER_LIFT = -HAND.screenHalfH + (CARD_H * HAND.hoverScale) / 2 + 0.3 - HAND.baseY;

const OPP_HAND = { distance: 30, baseY: 9.9, radius: 40, fitAngle: 22, maxDelta: 3.0, scale: 0.6 };
/**
 * The stack: a fan of cards held at the right of the screen, after Arena's StackCardHolder (docs/arena-reference.md).
 * The next to resolve stands square to the screen on the right. The rest fan out to its left behind it from one hinge
 * at their bottom middle, like a hand of cards: each older one swings its top 5° further left (20° in all), and all of
 * them are turned away from the viewer.
 */
export const STACK_FAN = {
  /**
   * The top card's centre when no frame is given. The Table gives one from the window (`StackFrame`): the top card
   * sits in the top right corner of it, against the right edge and high enough to stay clear of the prompt below.
   */
  anchor: new THREE.Vector3(8.5, 0.55, -24),
  maxDelta: THREE.MathUtils.degToRad(5),
  total: THREE.MathUtils.degToRad(20),
  maxShown: 10,
  /** well above a battlefield card's size (the stack is read from here), and short enough to fit between the badges
   *  along the top and the prompt at the bottom right */
  scale: 1.7,
  /** how far the older cards are turned away */
  turn: THREE.MathUtils.degToRad(-35),
  /** the older cards' hinge: this far left of the top card's bottom middle, and this far behind it (at scale 1) */
  lead: 0.6,
  back: 0.85,
  /** each older card a little behind the one before, along the way they all face */
  sep: 0.05,
  /** moved aside: off the right edge of the screen */
  dockShift: 14,
};

/** Whether a stack item gets a card of its own in the fan (an ability, a trigger) rather than its source card. */
export function isAbilityItem(item: StackItem): boolean {
  return item.ability || item.trigger;
}

/** Where the top card of the stack's fan goes, in the camera's units at the fan's depth: its right and top edges. */
export interface StackFrame {
  right: number;
  top: number;
}

/** Where each item on the stack sits in the fan (by stack item id); items with nothing to show are left out. */
export function stackFanLayout(stack: StackItem[], docked = false, frame?: StackFrame): Map<number, Placement> {
  const out = new Map<number, Placement>();
  const items = stack.filter((it) => isAbilityItem(it) || it.source != null);
  const shown = Math.min(items.length, STACK_FAN.maxShown);
  const delta = shown > 1 ? Math.min(STACK_FAN.maxDelta, STACK_FAN.total / (shown - 1)) : 0;
  const { scale } = STACK_FAN;
  const h = CARD_H * scale;
  const anchor = STACK_FAN.anchor.clone();
  if (frame) anchor.set(frame.right - (CARD_W * scale) / 2, frame.top - h / 2, anchor.z);
  const shift = docked ? STACK_FAN.dockShift : 0;
  // every older card turns the same way, so they all lie in parallel planes: each sits a little further back along
  // that facing, so none cuts through another
  const facing = new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), STACK_FAN.turn);
  const hinge = new THREE.Vector3(anchor.x + shift - STACK_FAN.lead * scale, anchor.y - h / 2, anchor.z - STACK_FAN.back * scale);
  items.forEach((item, i) => {
    // past the tenth, older cards wait under the oldest shown
    const d = Math.min(i, shown - 1);
    if (d === 0) {
      out.set(item.id, { space: 'rig', pos: anchor.clone().setX(anchor.x + shift), rot: new THREE.Euler(0, 0, 0, 'YXZ'), scale, faceUp: true, order: 200 });
      return;
    }
    const rot = new THREE.Euler(0, STACK_FAN.turn, d * delta, 'YXZ');
    // the card's centre is half its height up from its bottom middle, which stays on the hinge
    const pos = new THREE.Vector3(0, h / 2, 0).applyEuler(rot).add(hinge).addScaledVector(facing, -(d - 1) * STACK_FAN.sep);
    out.set(item.id, { space: 'rig', pos, rot, scale, faceUp: true, order: 200 - d });
  });
  return out;
}

/**
 * Your commander gets its own screen slot left of the hand, like Arena's Brawl command zone: low in the
 * bottom-left corner (your badge used to sit under it), leaving room above for its rising aura.
 */
const COMMAND_ANCHOR = new THREE.Vector3(-12.6, -5.55, -26);

export interface Seat {
  player: PlayerState;
  regions: Regions;
  piles: typeof LOCAL_PILES;
  /**
   * Turn around the table centre. Opponent seats are laid out the way Arena shows its opponent (cards
   * upright to someone looking across from the centre), so a camera yawed by rotY sees one exactly so.
   */
  rotY: number;
  /** pushes the seat away from the centre (along its own z) before it is turned */
  offsetZ: number;
  local: boolean;
}

/**
 * Multiplayer seat placement. Everyone gets full-size regions; the camera zooms instead.
 * You sit at the bottom, then clockwise: left, across, right (3 players: left and right).
 */
const MP_LOCAL_OFFSET = 6;
const MP_ACROSS_OFFSET = -6;
/** side seats: their creature row's inner edge lands just outside your battlefield's width */
const MP_SIDE_OFFSET = -24;

/**
 * Who still has a seat, and the table in the middle of rearranging itself. A game of three or more down to two
 * becomes a duel: the lost players leave the table (`out`), and the two left take the duel's seats. While that
 * happens (`morph`, t 0..1 eased), every seat still stands, the survivors' turned and slid part of the way from
 * where they sat to their duel seat, so a side seat swings round to the far side rather than cutting across.
 */
export const seating: {
  out: Set<number>;
  morph: { t: number; survivors: Set<number>; leaving: Set<number> } | null;
} = { out: new Set(), morph: null };

/**
 * How far a duel's opponent sits back from the middle (along -z), into the room above their board, so their
 * creatures and what hangs off them aren't pressed up against yours.
 */
export const DUEL_OPP_OFFSET = -2.2;

/** The ritual circle in the table's middle: round a duel's two mats (midway between them), and the larger one at a table of three or four. */
export const DUEL_CIRCLE = { x: 0, z: -1.25 + DUEL_OPP_OFFSET / 2, r: 9 };
export const TABLE_CIRCLE = { x: 0, z: 0, r: 14 };

/** The duel's seats: both square to the table, you at its middle and the opponent across (the 2-player branch of seatsFor). */
function duelOffset(local: boolean): number {
  return local ? 0 : DUEL_OPP_OFFSET;
}

export function seatsFor(state: GameState, localId: number): Seat[] {
  const seats = baseSeats(state, localId);
  const m = seating.morph;
  if (!m) return seats;
  return seats.map((s) => {
    if (!m.survivors.has(s.player.id)) return s;
    // the short way round to square (a seat on your left turns clockwise to face you, one on your right back)
    let d = -s.rotY;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return { ...s, rotY: s.rotY + d * m.t, offsetZ: s.offsetZ + (duelOffset(s.local) - s.offsetZ) * m.t };
  });
}

function baseSeats(state: GameState, localId: number): Seat[] {
  const order = state.players.filter((p) => !seating.out.has(p.id));
  const li = order.findIndex((p) => p.id === localId);
  const rotated = li >= 0 ? [...order.slice(li), ...order.slice(0, li)] : order;
  if (rotated.length <= 2) {
    return rotated.map((p, i) => ({
      player: p,
      regions: i === 0 ? LOCAL_REGIONS : OPP_REGIONS,
      piles: i === 0 ? LOCAL_PILES : OPP_PILES,
      rotY: 0,
      offsetZ: duelOffset(i === 0),
      local: i === 0,
    }));
  }
  const opp = rotated.length === 3 ? ['left', 'right'] : ['left', 'across', 'right'];
  return rotated.map((p, i) => {
    if (i === 0) return { player: p, regions: LOCAL_REGIONS, piles: LOCAL_PILES, rotY: 0, offsetZ: MP_LOCAL_OFFSET, local: true };
    const where = opp[i - 1];
    const rotY = where === 'left' ? Math.PI / 2 : where === 'right' ? -Math.PI / 2 : 0;
    return { player: p, regions: OPP_REGIONS, piles: OPP_PILES, rotY, offsetZ: where === 'across' ? MP_ACROSS_OFFSET : MP_SIDE_OFFSET, local: false };
  });
}

const Y_AXIS = new THREE.Vector3(0, 1, 0);

/** Seat-local table point → world. */
function seatToWorld(seat: Seat, v: THREE.Vector3): THREE.Vector3 {
  const p = v.clone();
  p.z += seat.offsetZ;
  if (seat.rotY !== 0) p.applyAxisAngle(Y_AXIS, seat.rotY);
  return p;
}

/** World → seat-local table point. */
function worldToSeat(seat: Seat, v: THREE.Vector3): THREE.Vector3 {
  const p = v.clone();
  if (seat.rotY !== 0) p.applyAxisAngle(Y_AXIS, -seat.rotY);
  p.z -= seat.offsetZ;
  return p;
}

/** Each seat's whole footprint (battlefield, piles, avatar) in seat-local coordinates. */
function footprint(seat: Seat): Rect {
  return seat.local ? { x: -24.6, z: -0.8, w: 49.2, h: 14 } : { x: -24.6, z: -15.6, w: 49.2, h: 13.8 };
}

/** The inset mat drawn under each battlefield, seat-local. */
function matRect(seat: Seat): Rect {
  return seat.local ? { x: -21.8, z: -0.6, w: 43.6, h: 11.2 } : { x: -21.8, z: -12.6, w: 43.6, h: 10.7 };
}

function rectWorld(seat: Seat, r: Rect): THREE.Vector3[] {
  return [
    [r.x, r.z],
    [r.x + r.w, r.z],
    [r.x + r.w, r.z + r.h],
    [r.x, r.z + r.h],
  ].map(([x, z]) => seatToWorld(seat, new THREE.Vector3(x, 0, z)));
}

export interface SeatFrame {
  playerId: number;
  local: boolean;
  rotY: number;
  /** footprint corners on the table */
  corners: THREE.Vector3[];
  center: THREE.Vector3;
}

/** Where every seat sits, for the camera director. */
export function seatFrames(state: GameState, localId: number): SeatFrame[] {
  return seatsFor(state, localId).map((seat) => {
    const corners = rectWorld(seat, footprint(seat));
    const center = corners.reduce((a, c) => a.add(c), new THREE.Vector3()).multiplyScalar(1 / corners.length);
    return { playerId: seat.player.id, local: seat.local, rotY: seat.rotY, corners, center };
  });
}

/** Battlefield mats as world-space boxes (minX, minZ, maxX, maxZ) for the table shader. */
export function tableMats(state: GameState, localId: number): THREE.Vector4[] {
  return seatsFor(state, localId).map((seat) => {
    const pts = rectWorld(seat, matRect(seat));
    const xs = pts.map((p) => p.x);
    const zs = pts.map((p) => p.z);
    return new THREE.Vector4(Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs));
  });
}

/** The middle of each seat's mat on the table (tableMats order), wherever the seat stands this moment. */
export function matCentres(state: GameState, localId: number): THREE.Vector3[] {
  return seatsFor(state, localId).map((seat) => {
    const r = matRect(seat);
    return seatToWorld(seat, new THREE.Vector3(r.x + r.w / 2, 0, r.z + r.h / 2));
  });
}

/** Each mat's commander colour identity, in tableMats order ("" colourless, undefined outside Commander). */
export function matIdentities(state: GameState, localId: number): (string | undefined)[] {
  return seatsFor(state, localId).map((seat) => seat.player.identity);
}

/** Whose side of the table a point belongs to: the seat whose footprint is nearest. */
export function seatAt(state: GameState, localId: number, point: THREE.Vector3): number | null {
  let best: number | null = null;
  let bestD = Infinity;
  for (const seat of seatsFor(state, localId)) {
    const p = worldToSeat(seat, point);
    const r = footprint(seat);
    const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.w));
    const dz = Math.max(r.z - p.z, 0, p.z - (r.z + r.h));
    const d = Math.hypot(dx, dz);
    if (d < bestD) {
      bestD = d;
      best = seat.player.id;
    }
  }
  return best;
}

function categorize(c: CardState): 'creatures' | 'lands' | 'other' {
  if (c.creature || c.planeswalker) return 'creatures';
  if (c.land) return 'lands';
  return 'other';
}

/** Cards that look the same collapse into one stack, like Arena's land and token piles. */
export function stackKey(c: CardState, attachedCount: number): string | null {
  if (attachedCount > 0 || c.attacking || c.blocking) return null;
  if (Object.values(c.counters ?? {}).some((n) => n > 0)) return null;
  if (!(c.land || c.token)) return null;
  return `${c.name}|${c.tapped}|${c.sick && c.creature}|${c.power}/${c.toughness}`;
}

interface Column {
  ids: number[];
  width: number;
}

export function computeLayout(
  state: GameState,
  localId: number,
  /** liftedHand: hand cards picked in a choice (mulligan bottom, discard), raised out of the fan */
  /** fanAround: a battlefield card the pointer is on; the pile it's in fans out into a row of cards to pick from */
  opts: { hoveredHand: number | null; handOrder: number[]; liftedHand?: Set<number>; hoveredCommand?: number | null; fanAround?: number | null; stackDocked?: boolean; stackFrame?: StackFrame },
): Map<number, Placement> {
  const out = new Map<number, Placement>();
  const cards = state.cards;
  const seats = seatsFor(state, localId);
  const flat = new THREE.Euler(-Math.PI / 2, 0, 0, 'YXZ');

  const localSeat = seats.find((s) => s.local);
  const strip = localSeat ? (localSeat.player.exilePlayable ?? []).filter((id) => cards[id]?.zone === 'Exile') : [];

  // Equipment and Auras tuck under what they're attached to, whoever controls each: an Aura of yours on an
  // opponent's creature sits under it on their side, not loose on yours
  const onField = new Set(seats.flatMap((s) => s.player.zones.Battlefield));
  const attachments = new Map<number, number[]>();
  for (const id of onField) {
    const host = cards[id]?.attachedTo;
    if (host != null && host !== id && onField.has(host)) attachments.set(host, [...(attachments.get(host) ?? []), id]);
  }

  for (const seat of seats) {
    const p = seat.player;
    const regions: Regions = seat.regions;
    // ---- battlefield ----
    // permanents controlled by this player but owned elsewhere still show on this side
    const groups: Record<'creatures' | 'lands' | 'other', Column[]> = { creatures: [], lands: [], other: [] };
    const stacks = new Map<string, Column>();
    for (const id of p.zones.Battlefield) {
      const c = cards[id];
      if (!c) continue;
      const host = c.attachedTo;
      if (host != null && attachments.get(host)?.includes(id)) continue; // placed with its host
      const cat = categorize(c);
      const key = stackKey(c, attachments.get(id)?.length ?? 0);
      const w = c.tapped ? CARD_H : CARD_W;
      if (key) {
        const col = stacks.get(cat + key);
        if (col && col.ids.length < 8) {
          col.ids.push(id);
          continue;
        }
        const fresh = { ids: [id], width: w };
        stacks.set(cat + key, fresh);
        groups[cat].push(fresh);
      } else {
        groups[cat].push({ ids: [id], width: w });
      }
    }

    for (const cat of ['creatures', 'lands', 'other'] as const) {
      const region = regions[cat];
      const cols = groups[cat];
      if (cols.length === 0) continue;
      const stackExtra = (col: Column) => Math.min(col.ids.length - 1, 3) * 0.32;
      // full size, or as large as lets the whole row fit the region's width (gutters shrink with the cards)
      const max = region.max * BOARD_SCALE;
      const units = cols.reduce((acc, col) => acc + col.width + stackExtra(col), 0) + (region.gutter / max) * (cols.length - 1);
      const scale = Math.min(max, region.rect.w / units);
      const gutter = (region.gutter / max) * scale;
      let x = region.rect.x + (region.rect.w - units * scale) / 2;
      const zMid = region.rect.z + region.rect.h / 2;
      for (const col of cols) {
        const colW = (col.width + stackExtra(col)) * scale;
        // the pile under the pointer opens up the table (toward the middle), each card overlapping the one below
        // with enough of it showing to pick it, lifted over everything there. Not sideways: the piles beside it
        // stay uncovered, so sliding along the row moves straight from one pile to the next
        if (col.ids.length > 1 && opts.fanAround != null && col.ids.includes(opts.fanAround)) {
          const n = col.ids.length;
          const depth = (CARD_W + CARD_H - col.width) * scale; // a card's extent up the table (tapped: its width)
          const step = Math.min(depth * 0.45, (CARD_H * scale * 2.6) / Math.max(1, n - 1));
          const cx = x + (col.width * scale) / 2;
          // toward the middle of the table: up for your side, down for those across (in seat space, -z is forward)
          col.ids.forEach((id, i) => {
            const c = cards[id];
            const local = new THREE.Vector3(cx, 0.55 + i * 0.03, zMid - i * step);
            const rot = flat.clone();
            rot.y = seat.rotY + (c.tapped ? -Math.PI / 2 : 0);
            out.set(id, { space: 'table', pos: seatToWorld(seat, local), rot, scale, faceUp: c.visible, order: 20 + i });
          });
          x += colW + gutter;
          continue;
        }
        col.ids.forEach((id, i) => {
          const c = cards[id];
          const off = Math.min(i, 3) * 0.32 * scale;
          // attackers step toward the opponent; blockers step out to meet them
          const attackPush = c.attacking || c.blocking ? (seat.local ? -1.4 : 1.4) : 0;
          // attachments tuck under their host and poke out above its top edge in a cascade, each a strip further
          // up and further under than the last, so every name bar reads (up is toward the middle on your side, and
          // into the room behind an opponent's row, so the host stays put and clear of the row below it); cards
          // mutated under it poke out below its bottom edge, rules text showing (cardStatus draws them), and the
          // host moves up by half of that
          const attached = attachments.get(id) ?? [];
          const peeks = attached.map((aid) => attachPeek(cards[aid]));
          const below = (c.mutatedUnder?.length ?? 0) * MUTATE_PEEK * scale;
          const local = new THREE.Vector3(x + (col.width * scale) / 2 + off, 0.02 + i * 0.012, zMid + attackPush - off * 0.35 - below / 2);
          const world = seatToWorld(seat, local);
          const rot = flat.clone();
          rot.y = seat.rotY + (c.tapped ? -Math.PI / 2 : 0);
          out.set(id, { space: 'table', pos: world, rot, scale, faceUp: c.visible, order: i });

          // top edges are toward -z in every seat's own space (cards turn with their seat), so this is the
          // top on every side of the table; an attachment controlled by someone else turns with its host
          const hostHalf = (c.tapped ? CARD_W : CARD_H) / 2;
          let reach = 0;
          attached.forEach((aid, ai) => {
            const at = cards[aid];
            const half = (at?.tapped ? CARD_W : CARD_H) / 2;
            reach += peeks[ai];
            const a = new THREE.Vector3(local.x, 0.01 - (ai + 1) * 0.006, local.z - (hostHalf - half + reach) * scale);
            const aRot = flat.clone();
            aRot.y = seat.rotY + (at?.tapped ? -Math.PI / 2 : 0);
            out.set(aid, { space: 'table', pos: seatToWorld(seat, a), rot: aRot, scale, faceUp: true, order: -1 - ai });
          });
        });
        x += colW + gutter;
      }
    }

    // ---- piles ----
    const pile = (ids: number[], anchor: THREE.Vector3, scale: number, faceUp: boolean, spread = 0) => {
      ids.forEach((id, i) => {
        const v = anchor.clone().add(new THREE.Vector3(0, 0.03 + i * 0.006, spread * i));
        const rot = flat.clone();
        rot.y = seat.rotY;
        out.set(id, { space: 'table', pos: seatToWorld(seat, v), rot, scale, faceUp, order: i });
      });
    };
    const pileScale = seat.local ? 0.7 : 0.55;
    // a top of library its owner may look at sits face up on the library pile (same height as the pile mesh)
    if (p.zones.LibraryTop != null) {
      const height = libraryHeight(p.zones.LibraryCount);
      const rot = flat.clone();
      rot.y = seat.rotY;
      out.set(p.zones.LibraryTop, { space: 'table', pos: seatToWorld(seat, seat.piles.library.clone().setY(height + 0.02)), rot, scale: pileScale, faceUp: true, order: 0 });
    }
    pile(p.zones.Graveyard, seat.piles.graveyard, pileScale, true);
    pile(p.zones.Exile, seat.piles.exile, pileScale, true);
    if (seat.local) {
      // your commanders take the front of the slot; anything else there (speed, emblems) fans out behind them
      const command = [...p.zones.Command].sort((a, b) => Number(!!state.cards[b]?.commander) - Number(!!state.cards[a]?.commander));
      command.forEach((id, i) => {
        // hovered, it grows where it is (lifted toward you, nudged in from the screen's edge) instead of
        // opening the zoom beside it
        const hovered = opts.hoveredCommand === id;
        out.set(id, {
          space: 'rig',
          pos: COMMAND_ANCHOR.clone().add(new THREE.Vector3(i * 1.4 + (hovered ? 0.7 : 0), i * 0.25 + (hovered ? 0.9 : 0), i * 0.05 + (hovered ? 0.8 : 0))),
          rot: hovered ? new THREE.Euler(0, 0.05, 0, 'YXZ') : new THREE.Euler(0, 0.12, 0.04, 'YXZ'),
          scale: hovered ? 1.4 : 0.95,
          faceUp: true,
          order: hovered ? 1000 : i,
        });
      });
    } else {
      pile(p.zones.Command, seat.piles.command, 0.7, true, 0.9);
    }

    // ---- hands ----
    if (seat.local) {
      const order = opts.handOrder.filter((id) => p.zones.Hand.includes(id));
      for (const id of p.zones.Hand) if (!order.includes(id)) order.push(id);
      layoutLocalHand(order, opts.hoveredHand, out, opts.liftedHand);
    } else if (seats.length === 2) {
      layoutOpponentHand(p.zones.Hand, out);
    } else {
      // multiplayer opponents: a small face-down fan along the far edge of their side
      const n = p.zones.Hand.length;
      const step = Math.min(1.1, 14 / Math.max(1, n));
      p.zones.Hand.forEach((id, i) => {
        const v = new THREE.Vector3(2 + (i - (n - 1) / 2) * step, 0.05 + i * 0.01, -14.3);
        const rot = flat.clone();
        rot.y = seat.rotY + (i - (n - 1) / 2) * 0.03;
        out.set(id, { space: 'table', pos: seatToWorld(seat, v), rot, scale: 0.5, faceUp: false, order: i });
      });
    }
  }

  // ---- stack: a fan at the right of the screen; a spell is its own card (abilities get theirs from the Table) ----
  const fan = stackFanLayout(state.stack, opts.stackDocked, opts.stackFrame);
  for (const item of state.stack) {
    const p = fan.get(item.id);
    if (p && !isAbilityItem(item)) out.set(item.source!, p);
  }

  // ---- exiled cards with hit counters, gathered in the middle of the table (they face you, to be read) ----
  const hits = hitCounterRow(state, localId);
  let hi = 0;
  for (const [id, pos] of hits.cards) {
    out.set(id, { space: 'table', pos, rot: flat.clone(), scale: hits.scale, faceUp: true, order: hi++ });
  }

  // ---- cards you may play from exile, laid out just below your mat (wherever their owner's exile is) ----
  if (localSeat && strip.length) {
    const { start, step } = stripSpacing(strip.length);
    strip.forEach((id, i) => {
      const local = new THREE.Vector3(start + step * i, 0.03 + i * 0.004, EXILE_STRIP.z + EXILE_STRIP.h / 2);
      const rot = flat.clone();
      rot.y = localSeat.rotY;
      out.set(id, { space: 'table', pos: seatToWorld(localSeat, local), rot, scale: EXILE_STRIP.scale, faceUp: true, order: i });
    });
  }

  return out;
}

/** The band's card centres: centred, spaced out, overlapping like a fanned row when there are too many. */
function stripSpacing(n: number): { start: number; step: number } {
  const w = CARD_W * EXILE_STRIP.scale;
  const natural = n * w + (n - 1) * EXILE_STRIP.gutter;
  const step = natural > EXILE_STRIP.w ? (EXILE_STRIP.w - w) / Math.max(1, n - 1) : w + EXILE_STRIP.gutter;
  const start = EXILE_STRIP.x + (EXILE_STRIP.w - (step * (n - 1) + w)) / 2 + w / 2;
  return { start, step };
}

/** Where the "Playable from exile" label sits (just above the band's first card), or null when it's empty. */
export function exileStripAnchor(state: GameState, localId: number): THREE.Vector3 | null {
  const seat = seatsFor(state, localId).find((s) => s.local);
  const n = (seat?.player.exilePlayable ?? []).filter((id) => state.cards[id]?.zone === 'Exile').length;
  if (!seat || n === 0) return null;
  const { start } = stripSpacing(n);
  const halfH = (CARD_H * EXILE_STRIP.scale) / 2;
  return seatToWorld(seat, new THREE.Vector3(start - (CARD_W * EXILE_STRIP.scale) / 2, 0, EXILE_STRIP.z + EXILE_STRIP.h / 2 - halfH - 0.15));
}

/** Which of n fan slots lies nearest a hand card held at rig-space x (for reordering by drag). */
export function nearestHandSlot(n: number, x: number): number {
  const delta = n > 1 ? Math.min(HAND.maxDelta, handFit / (n - 1)) : 0;
  const start = (-delta * (n - 1)) / 2;
  let best = 0;
  for (let i = 1; i < n; i++) {
    const xi = Math.sin(THREE.MathUtils.degToRad(start + delta * i)) * HAND.radius;
    const xb = Math.sin(THREE.MathUtils.degToRad(start + delta * best)) * HAND.radius;
    if (Math.abs(xi - x) < Math.abs(xb - x)) best = i;
  }
  return best;
}

/** How far a picked hand card rises (about a third of a card). */
const PICKED_LIFT = 2.4;

function layoutLocalHand(ids: number[], hovered: number | null, out: Map<number, Placement>, lifted?: Set<number>): void {
  const n = ids.length;
  if (n === 0) return;
  const delta = n > 1 ? Math.min(HAND.maxDelta, handFit / (n - 1)) : 0;
  const start = (-delta * (n - 1)) / 2;
  const hi = hovered == null ? -1 : ids.indexOf(hovered);
  ids.forEach((id, i) => {
    let deg = start + delta * i;
    // neighbours of the hovered card lean away from it
    if (hi >= 0 && i !== hi) deg += Math.sign(i - hi) * Math.max(0, 2.6 - Math.abs(i - hi) * 0.6);
    const a = THREE.MathUtils.degToRad(deg);
    const isHover = i === hi;
    const lift = !isHover && lifted?.has(id) ? PICKED_LIFT : 0;
    const x = Math.sin(a) * HAND.radius;
    const y = HAND.baseY + (Math.cos(a) - 1) * HAND.radius + (isHover ? HOVER_LIFT : lift);
    const z = -HAND.distance + i * 0.02 + (isHover ? 0.6 : lift ? 0.3 : 0);
    out.set(id, {
      space: 'rig',
      pos: new THREE.Vector3(x, y, z),
      rot: new THREE.Euler(0, isHover ? 0 : THREE.MathUtils.degToRad(HAND.overlapTilt) * 0.25, isHover ? 0 : -a, 'YXZ'),
      scale: isHover ? HAND.hoverScale : HAND.scale,
      faceUp: true,
      order: isHover ? 1000 : i,
    });
  });
}

function layoutOpponentHand(ids: number[], out: Map<number, Placement>): void {
  const n = ids.length;
  const delta = n > 1 ? Math.min(OPP_HAND.maxDelta, OPP_HAND.fitAngle / (n - 1)) : 0;
  const start = (-delta * (n - 1)) / 2;
  ids.forEach((id, i) => {
    const a = THREE.MathUtils.degToRad(start + delta * i);
    out.set(id, {
      space: 'rig',
      pos: new THREE.Vector3(Math.sin(a) * OPP_HAND.radius, OPP_HAND.baseY - (Math.cos(a) - 1) * OPP_HAND.radius, -OPP_HAND.distance + i * 0.02),
      rot: new THREE.Euler(0, 0, a, 'YXZ'),
      scale: OPP_HAND.scale,
      faceUp: false,
      order: i,
    });
  });
}

/** How tall a library's pile stands. */
export function libraryHeight(count: number): number {
  return Math.max(0.001, Math.min(1.4, count * 0.019));
}

/** Where a player's library sits, for draw / mill animations and the pile mesh. */
export function libraryAnchor(state: GameState, localId: number, playerId: number): THREE.Vector3 | null {
  const seat = seatsFor(state, localId).find((s) => s.player.id === playerId);
  if (!seat) return null;
  return seatToWorld(seat, seat.piles.library);
}

export function seatRotation(state: GameState, localId: number, playerId: number): { rotY: number; local: boolean } | null {
  const seat = seatsFor(state, localId).find((s) => s.player.id === playerId);
  return seat ? { rotY: seat.rotY, local: seat.local } : null;
}

/** Each player's avatar plate, as a point on the table. */
export function avatarAnchor(state: GameState, localId: number, playerId: number): THREE.Vector3 | null {
  const seat = seatsFor(state, localId).find((s) => s.player.id === playerId);
  if (!seat || seating.morph?.leaving.has(playerId)) return null;
  if (seat.local) return seatToWorld(seat, new THREE.Vector3(-17.5, 0, 12.2));
  // the seat on your left has its plate at its far end, clear of your commander in the bottom-left corner
  return seatToWorld(seat, new THREE.Vector3(seat.rotY > 0 ? 17 : -17, 0, -14.4));
}
