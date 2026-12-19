import * as THREE from 'three';
import gsap from 'gsap';
import type { CardState, GameEvent, GameState, Prompt, Ref, Selection, StackItem, UpdateMsg, ZoneName } from '../protocol';
import { CARD_H, CARD_W, CardObject, warmDissolves, type Highlight } from '../scene/cardMesh';
import { AbilityCard, abilityItemOf } from '../scene/abilityCard';
import { attachmentHasBadge, avatarAnchor, computeLayout, isAbilityItem, STACK_FAN, stackFanLayout, type StackFrame, DUEL_CIRCLE, libraryAnchor, libraryHeight, matCentres, matIdentities, nearestHandSlot, seatAt, seatFrames, seatRotation, seatsFor, seating, tableMats, type Placement, stackKey } from '../scene/layout';
import { Arrows, colorFor, floatText, Fx, type LinkMark } from '../scene/fx';
import { CommandAura } from '../scene/commandAura';
import { tickStatus, type StatusContext } from '../scene/cardStatus';
import { CardFx, tickFx, type WarpSwirl } from '../scene/cardFx';
import { Blood } from '../scene/blood';
import { MonarchDust } from '../scene/monarchDust';
import { GhostSkulls } from '../scene/ghostSkull';
import { Frame, Magic, type Hue } from '../scene/magic';
import { ManaFlow, type ManaTarget } from '../scene/manaFlow';
import { SPOT_POS, SPOT_SCALE, Spotlight } from '../scene/spotlight';
import { Collapse } from '../scene/collapse';
import { VineDefeat, type VineTarget } from '../scene/vines';
import { envInfo } from '../scene/environments';
import { settings } from '../settings';
import { sfx } from '../audio';
import type { Stage } from '../scene/stage';
import { cardBackTexture } from '../scene/textures';
import { SLEEVE_FOR_FINISH, sleeveMaterial } from '../rebuilt/sleeve.js';

/**
 * Seconds for each zone transition, from Arena's SplineMovementData speeds (duration ≈ 1/speed),
 * see docs/arena-reference.md. Keys are "from>to".
 */
const MOVE_TIME: Record<string, number> = {
  'Hand>Stack': 0.5,
  'Stack>Battlefield': 0.57,
  'Hand>Battlefield': 0.33,
  'Library>Hand': 0.9,
  'Stack>Graveyard': 0.5,
  'Battlefield>Hand': 0.7,
  'Graveyard>Hand': 0.8,
  'Command>Stack': 0.5,
  'Stack>Command': 0.6,
  'Battlefield>Command': 0.6,
};
const DEFAULT_MOVE = 0.8;
/** how long a table of three or four takes to close up into a duel once only two are left (s) */
const RESEAT_SECONDS = 2.8;
/** the pause between the last defeat settling and the table closing up (ms) */
const RESEAT_PAUSE_MS = 700;
/** in the enclave, a lost player's card higher than this off the table is in the air: it fades rather than being seized */
const LOST_RESTING_Y = 1.5;
/** how long a lost player's flyers take to come down before the brambles seize them (ms) */
const LANDING_MS = 450;

/** Zones we draw; a card reported in one of these but not yet listed there is mid-move. */
const IN_TRANSIT_ZONES = new Set<string>(['Stack', 'Battlefield', 'Hand', 'Graveyard', 'Exile', 'Command']);

const EASE: Record<string, string> = {
  'Hand>Stack': 'power2.out',
  'Stack>Battlefield': 'back.out(1.15)',
  'Hand>Battlefield': 'power3.in',
  'Library>Hand': 'power2.inOut',
};

/** Arena tiers its combat lunge by power: weaker creatures strike fast, big ones wind up. */
function strikeTiming(power: number): { strike: number; ret: number } {
  if (power <= 1) return { strike: 1 / 3, ret: 1 / 1.5 };
  if (power <= 3) return { strike: 1 / 2.5, ret: 1 / 1.25 };
  if (power <= 7) return { strike: 1 / 2.0, ret: 1 / 0.6 / 2 };
  return { strike: 1 / 1.5, ret: 1 / 0.5 / 2 };
}

/**
 * The stack's top card in the window: its right edge this many CSS pixels in from the window's right edge, its top
 * edge this far down (a fraction of the height: just under the badges along the top, so the card's bottom stays above
 * the prompt at the bottom right).
 */
const STACK_EDGE_PX = 24;
const STACK_TOP = 0.205;

interface Snapshot {
  zone: ZoneName | null;
  world: THREE.Matrix4;
}

/** What took a card off (or put it onto) the battlefield, when a resolving spell did (the bridge's Causes.java). */
interface FxCause {
  source: number;
  name: string;
  colors: string;
  controller?: number;
  api?: string;
  targeted: boolean;
  overloaded: boolean;
  ability: boolean;
}

const corner = new THREE.Vector3();
/**
 * A card coming down onto the table turns flat as it falls, and in the last moments of the fall it can still be
 * at an angle low enough for a corner to dip under the mat: lift it so no corner is below where it will lie.
 */
function keepAbove(root: THREE.Object3D, floor: number): void {
  root.updateMatrix();
  let low = Infinity;
  for (const x of [-CARD_W / 2, CARD_W / 2]) {
    for (const y of [-CARD_H / 2, CARD_H / 2]) {
      low = Math.min(low, corner.set(x, y, 0).applyMatrix4(root.matrix).y);
    }
  }
  if (low < floor) root.position.y += floor - low;
}

export class Table {
  readonly cards = new Map<number, CardObject>();
  state: GameState | null = null;
  prompt: Prompt = { message: '' };
  selection: Selection = { cards: [], min: 0, max: 0, targets: [], chosen: [], actionable: [] };
  localId = -1;
  hoveredHand: number | null = null;
  /** your commander in its slot by the hand, while hovered (it grows in place) */
  hoveredCommand: number | null = null;
  /** the battlefield card whose pile is fanned out (layout's fanAround), and the timer that closes it */
  private fanAround: number | null = null;
  private fanClose = 0;
  handOrder: number[] = [];
  /** >1 when the update queue is backed up and animations should hurry. */
  timeScale = 1;
  private hitStopToken = 0;
  /** life shown on a plate ahead of the engine: set when a blow lands, cleared once the engine's total moves */
  private lifeShown = new Map<number, { value: number; base: number; at: number }>();
  /** Set by the app: shows an opponent's spell and resolves when the player has seen it. */
  onOpponentCast: ((card: CardState, who: string) => Promise<void>) | null = null;
  /** Set by the app: a player took damage (their plate reacts). */
  onPlayerHit: ((pid: number, amount: number) => void) | null = null;

  private readonly fx: Fx;
  private readonly magic: Magic;
  private readonly manaFlow: ManaFlow;
  private readonly spotlight: Spotlight;
  private readonly collapse: Collapse;
  /** the enclave's defeat: vines dragging the lost board under */
  private readonly vines: VineDefeat;
  /** players whose mats have collapsed (they lost): nothing of theirs is drawn on the table any more */
  private readonly sunk = new Set<number>();
  /** cards sinking (or sunk) into a collapsed mat, each resolving when it has gone */
  private readonly buried = new Map<number, Promise<void>>();
  /** collapses still playing (the game-over screen waits for them) */
  private readonly collapsing = new Set<Promise<void>>();
  /** this game has closed up into a duel (or never will again): see reseat */
  private reseatDone = false;
  /** the reseat under way, stopped if a new game begins in the middle of it */
  private reseatTween: gsap.core.Tween | null = null;
  /** counts the games this table has been reset for */
  private games = 0;
  /** the table is closing up into a duel, over this many seconds (the camera goes with it) */
  onReseat: ((seconds: number) => number) | null = null;
  /** the table is a duel now */
  onReseated: (() => void) | null = null;
  private readonly arrows: Arrows;
  /** the arrow drawn while dragging an attacker or blocker toward its target */
  private readonly aimArrows: Arrows;
  /** the frame and rising aura around your commander in its slot by the hand */
  private readonly commandAura: CommandAura;
  /** the little ghosts of creatures killed by a spell or effect */
  private readonly ghosts: GhostSkulls;
  /** the card effects made of Blender pieces: exile's void hand, the destroys' claw and daggers, Chaos Warp, the Rift */
  private readonly cardFx: CardFx;
  /** Chaos Warp swirls waiting for what the reveal brings, by the warp's card */
  private readonly openWarps = new Map<number, Promise<WarpSwirl | null>>();
  /** golden dust over the monarch's mat */
  private readonly monarchDust: MonarchDust;
  private readonly blood: Blood;
  /** creatures killed by a spell or effect in the update being played, with the colours of what killed them */
  private slain = new Map<number, string>();
  private aimCard: number | null = null;
  /** your creatures picked with a selection box while declaring attackers or blockers, to be sent together */
  readonly group = new Set<number>();
  /** each ability and trigger on the stack as a card of its own in the stack's fan, by stack item id */
  private readonly abilityCards = new Map<number, AbilityCard>();
  /** the whole Stack list is open in the panel: the fan moves aside, the list shows it all */
  private stackListOpen = false;
  /** the fan is moved aside (the list is open, or it would cover a card you're asked to pick) */
  private stackDocked = false;
  /** commanders on the stack that have had their spotlight (one per cast) */
  private readonly spotlit = new Set<number>();
  private readonly libraries = new Map<number, THREE.Mesh>();
  private readonly flying = new Set<number>();
  /** cards in flight, resolving when each lands (effects on a card wait for it to arrive) */
  private readonly landings = new Map<number, Promise<void>>();
  private layout = new Map<number, Placement>();
  /** Invisible, unmoving click targets for hand cards at their resting slots. */
  private readonly handZones = new Map<number, THREE.Mesh>();
  private readonly zoneGeo = new THREE.PlaneGeometry(CARD_W, CARD_H);
  private readonly zoneMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false });

  constructor(private readonly stage: Stage) {
    // the stack's fan is placed against the window's edge, in pixels
    window.addEventListener('resize', () => this.relayout(0));
    this.fx = new Fx(stage);
    this.spotlight = new Spotlight(stage);
    this.magic = new Magic(stage);
    this.manaFlow = new ManaFlow(stage, this.magic, () => this.timeScale);
    this.collapse = new Collapse(stage, this.magic);
    this.vines = new VineDefeat(stage);
    this.arrows = new Arrows(stage);
    this.aimArrows = new Arrows(stage);
    this.commandAura = new CommandAura(stage);
    this.ghosts = new GhostSkulls(stage);
    this.cardFx = new CardFx({
      scene: stage.scene,
      renderer: stage.renderer,
      timeScale: () => this.timeScale,
      burst: (at, colors, size) => this.magic.burst(at, colors, size),
      trail: (at, colors, size) => this.magic.trail(at, colors, size),
      sound: sfx,
      pan: (at) => this.panOf(at),
    });
    this.monarchDust = new MonarchDust(stage);
    this.blood = new Blood(stage);
    warmDissolves(stage.scene);
    stage.onTick((dt) => {
      tickStatus(dt);
      tickFx(dt);
      for (const c of this.cards.values()) c.tick(dt);
      this.followBadges();
      this.syncCommandAura();
    });
  }

  reset(): void {
    this.monarchDust.setMat(null);
    this.blood.clear();
    for (const t of this.topLeaving.values()) window.clearTimeout(t);
    this.topLeaving.clear();
    for (const c of this.cards.values()) c.dispose();
    this.cards.clear();
    for (const a of this.abilityCards.values()) a.dispose();
    this.abilityCards.clear();
    this.stackDocked = false;
    this.spotlit.clear();
    this.collapse.clear();
    this.vines.clear();
    this.stage.clearMatLost();
    this.commandAura.clear();
    this.ghosts.clear();
    this.sunk.clear();
    this.buried.clear();
    this.games++;
    this.reseatTween?.kill();
    this.reseatTween = null;
    seating.out.clear();
    seating.morph = null;
    this.reseatDone = false;
    for (const m of this.libraries.values()) m.removeFromParent();
    this.libraries.clear();
    this.state = null;
    this.handOrder = [];
    this.arrowSpecs = [];
    this.arrows.set([]);
  }

  // ---- update pipeline ----------------------------------------------------------------------------

  async apply(msg: UpdateMsg): Promise<void> {
    const prev = this.state;
    this.stackBefore = prev?.stack ?? [];
    const snapshots = new Map<number, Snapshot>();
    for (const [id, obj] of this.cards) {
      obj.root.updateWorldMatrix(true, false);
      snapshots.set(id, { zone: obj.state.zone, world: obj.root.matrixWorld.clone() });
    }

    // merge the card delta into our cache
    const cards: Record<string, CardState> = { ...(prev?.cards ?? {}) };
    for (const [id, c] of Object.entries(msg.state.cards)) cards[id] = c;
    if (prev) this.stateSounds(prev, msg.state.cards);
    const state: GameState = { ...msg.state, cards };
    this.state = state;
    for (const [pid, shown] of this.lifeShown) {
      const life = state.players.find((p) => p.id === pid)?.life;
      if (life !== shown.base) this.lifeShown.delete(pid);
    }
    // players about to take combat damage keep showing their old total until each blow visibly lands
    for (const e of msg.events) {
      const pid = e.event === 'PlayerDamaged' && e.combat ? (e.target as Ref)?.player : undefined;
      if (pid == null || this.lifeShown.has(pid)) continue;
      const before = prev?.players.find((p) => p.id === pid)?.life;
      const base = state.players.find((p) => p.id === pid)?.life;
      if (before != null && base != null) this.lifeShown.set(pid, { value: before, base, at: performance.now() });
    }
    this.prompt = msg.prompt;
    this.selection = msg.selection;

    // joining a game of three or four already down to two: it's a duel from the start (the lost have no seats)
    if (!prev && this.duelDue(state)) {
      this.reseatDone = true;
      for (const p of state.players) if (p.lost) seating.out.add(p.id);
    }
    // a player who has just lost: their mat collapses into magma (a scar already, if it happened before we joined)
    const losses: Promise<void>[] = [];
    for (const p of state.players) {
      if (!p.lost || this.sunk.has(p.id)) continue;
      this.sunk.add(p.id);
      if (prev) losses.push(this.playerLost(p.id, state));
      else this.lostMat(p.id, state, false);
    }

    const visibleIds = this.visibleCardIds(state);
    const fromLibrary = new Set<number>();
    for (const id of visibleIds) {
      const c = cards[id];
      if (!c) continue;
      let obj = this.cards.get(id);
      if (!obj) {
        obj = new CardObject(c);
        this.cards.set(id, obj);
        obj.statusContext = this.statusContextFor(obj);
        obj.refreshStatus();
        const top = c.zone === 'Library';
        if (this.spawn(obj, c, prev) && !top) fromLibrary.add(id);
        if (top && prev) void this.turnOver(obj, true);
      } else {
        const was = obj.state;
        const hadShield = obj.shielded;
        obj.update(c);
        // a shield counter used up: its bubble shatters
        if (hadShield && !obj.shielded && was.zone === 'Battlefield' && c.zone === 'Battlefield') this.fx.shatter(obj.root.getWorldPosition(new THREE.Vector3()), obj.root.scale.x);
        if (was.zone === 'Battlefield' && c.zone === 'Battlefield' && was.state !== c.state && was.name !== c.name) this.transform(obj);
      }
    }

    // an attachment shows above its host: its badge (counters, P/T) moves up into the strip that shows
    for (const id of visibleIds) {
      const c = cards[id];
      const host = c?.attachedTo != null && c.attachedTo !== id ? cards[c.attachedTo] : undefined;
      const obj = this.cards.get(id);
      obj?.setBadgeTop(c?.zone === 'Battlefield' && host?.zone === 'Battlefield' && attachmentHasBadge(c));
      if (obj) obj.floatWith = c?.zone === 'Battlefield' && host?.zone === 'Battlefield' && host.flying ? (this.cards.get(host.id) ?? null) : null;
    }
    this.stackDocked = this.stackListOpen || this.fanCoversPick(state);
    this.layout = computeLayout(state, this.localId, this.layoutOpts());
    this.syncAbilityCards(state, prev);
    this.updateLibraries(state);
    // the monarch's mat glitters (tableMats goes seat by seat, as seatsFor does)
    const seatOrder = seatsFor(state, this.localId);
    const crowned = seatOrder.findIndex((st) => st.player.monarch && !st.player.lost);
    this.monarchDust.setMat(crowned >= 0 ? (tableMats(state, this.localId)[crowned] ?? null) : null);
    this.updateHandZones();

    const tasks: Promise<void>[] = [...losses];
    const deaths = new Set<number>();
    this.slain = new Map();
    for (const e of msg.events) this.collectDeaths(e, snapshots, deaths);
    const slain = this.slain;
    // what moved each card off (or onto) the battlefield, when a resolving spell did: the effects key off it
    const leftBy = new Map<number, FxCause>(), cameBy = new Map<number, FxCause>();
    for (const e of msg.events) {
      if (e.event !== 'CardChangeZone' || !e.cause) continue;
      const id = (e.card as Ref)?.card;
      const from = (e.from as { zone?: string } | null)?.zone, to = (e.to as { zone?: string } | null)?.zone;
      if (id == null) continue;
      if (from === 'Battlefield' && to !== 'Battlefield') leftBy.set(id, e.cause as FxCause);
      if (to === 'Battlefield' && from !== 'Battlefield') cameBy.set(id, e.cause as FxCause);
    }
    // Chaos Warp: the swirl each warp opens, for what the reveal puts onto the battlefield to rise out of (it may come in
    // a later update: the reveal waits on a dialog). Kept open meanwhile; closed once the warp has left the stack and
    // nothing came of it
    const warps = this.openWarps;
    const warpArrivals = new Set([...cameBy.values()].filter((c) => c.name === 'Chaos Warp').map((c) => c.source));
    for (const [src, sw] of warps) {
      if (warpArrivals.has(src) || state.stack.some((it) => it.source === src)) continue;
      warps.delete(src);
      tasks.push(sw.then((s) => s?.rise(null, null)));
    }
    let riftFrom: number | null = null;
    // while a card plays out its exit (the claw, the daggers, exile's void, Chaos Warp), the rest of its row keeps its
    // place: closing up at once slid a neighbour (or a new token) into the card still being clawed or drawn under
    const exits = new Set<number>();
    for (const [cid, c] of leftBy) {
      const killer = c.targeted && c.api === 'Destroy' && /[GB]/.test(c.colors);
      const exile = c.targeted && c.api === 'ChangeZone' && cards[cid]?.zone === 'Exile';
      if (killer || exile || c.name === 'Chaos Warp') {
        const who = cards[cid]?.controller ?? prev?.cards[cid]?.controller;
        if (who != null) exits.add(who);
      }
    }
    const exitTasks: Promise<void>[] = [];
    let releaseRows: () => void = () => {};
    const rowsFree = new Promise<void>((r) => (releaseRows = r));
    // with combat damage in this update, creatures die only after every blow has landed and been seen,
    // and a creature that trades still gets to make its strike
    const combatDamage = msg.events.some((e) => (e.event === 'PlayerDamaged' && e.combat) || e.event === 'CardDamaged');
    let releaseDeaths: () => void = () => {};
    const deathsGo = combatDamage ? new Promise<void>((r) => (releaseDeaths = r)) : Promise.resolve();

    for (const [id, obj] of this.cards) {
      if (!visibleIds.has(id)) {
        // A card between zones (cast but not yet on the stack, etc.) stays where it is until it lands;
        // only a card that really went to its library or out of the game leaves the table.
        const zone = cards[id]?.zone;
        // ...except tokens (copies of cards and spells count) and Forge's effect cards ("Massacre Girl's Effect"):
        // tokens exist only on the battlefield and the stack, effects only while they last, so one listed nowhere
        // has ceased to exist and will never be listed again. Its last report can still
        // say Stack or Battlefield (a copied spell that resolved, a token that died and left the graveyard within
        // one update), so it can't wait to land.
        const tokenGone = !!cards[id]?.token || !!cards[id]?.effect;
        if (zone && IN_TRANSIT_ZONES.has(zone) && !tokenGone) continue;
        // The top of a library, no longer shown: the engine can take it out and put it straight back (a scry that
        // keeps it, a permission being worked out again), so it waits there a moment before turning face down.
        // A new top card showing replaces it at once.
        if (zone === 'Library' && obj.state.zone === 'Library') {
          const replaced = state.players.some((p) => p.id === obj.state.owner && p.zones.LibraryTop != null);
          if (replaced) this.dropTop(obj);
          else if (!this.topLeaving.has(id)) this.concealLater(obj);
          continue;
        }
        const snap = snapshots.get(id);
        const warp = leftBy.get(id);
        if (warp?.name === 'Chaos Warp' && snap?.zone === 'Battlefield' && !tokenGone) {
          // swallowed by the red swirl instead of flying home; what the reveal brings (if anything) rises out of it
          this.cards.delete(id);
          this.flying.add(id);
          const swirl = this.cardFx.warpSwallow(obj).then((sw) => {
            obj.dispose();
            this.flying.delete(id);
            return sw;
          });
          warps.set(warp.source, swirl);
          // (safety: a swirl nothing comes to closes by itself in time)
          setTimeout(() => {
            if (warps.get(warp.source) !== swirl) return;
            warps.delete(warp.source);
            void swirl.then((s) => s.rise(null, null));
          }, 30000);
          tasks.push(swirl.then(() => undefined));
          exitTasks.push(swirl.then(() => undefined));
          continue;
        }
        tasks.push(tokenGone ? deathsGo.then(() => this.vanish(obj, prev, snap, slain.get(id))) : this.vanish(obj, prev, snap));
        continue;
      }
      if (deaths.has(id)) {
        const snap = snapshots.get(id)!;
        const dying = deathsGo.then(() => this.dieThenPlace(obj, snap, slain.get(id), leftBy.get(id)));
        tasks.push(dying);
        if (leftBy.has(id)) exitTasks.push(dying);
        continue;
      }
      const target = this.layout.get(id);
      if (!target) continue;
      const before = snapshots.get(id);
      const zoneChanged = before && before.zone !== obj.state.zone;
      this.keepTop(obj);
      if (obj.state.zone !== 'Stack') this.spotlit.delete(id);
      const left = leftBy.get(id), came = cameBy.get(id);
      if (left?.name === 'Cyclonic Rift' && left.overloaded && before?.zone === 'Battlefield' && zoneChanged) {
        // an overloaded Rift: tornadoes spin out from the caster (once), and each card goes when one reaches it
        if (riftFrom == null) {
          riftFrom = left.controller ?? this.localId;
          void this.riftTornadoes(riftFrom, state);
        }
        tasks.push(this.riftSwept(obj, riftFrom, state, before.zone, target));
        continue;
      }
      if (left?.targeted && left.api === 'ChangeZone' && before?.zone === 'Battlefield' && obj.state.zone === 'Exile') {
        const going = this.exileThenPlace(obj, target);
        tasks.push(going);
        exitTasks.push(going);
        continue;
      }
      if (came?.name === 'Chaos Warp' && obj.state.zone === 'Battlefield') {
        // what Chaos Warp revealed: out of the swirl (the warped card itself, if it came straight back)
        const own = left?.name === 'Chaos Warp' ? this.cardFx.warpSwallow(obj) : null;
        const swirl = own ?? warps.get(came.source) ?? Promise.resolve(null);
        warps.delete(came.source);
        if (!own) obj.root.visible = false;
        this.flying.add(id);
        tasks.push(swirl.then(async (sw) => {
          if (!sw) {
            obj.root.visible = true;
            this.flying.delete(id);
            this.settle(obj, target, 0.3);
            return;
          }
          // its place, at the swirl's height, so it rises into the right size and turn
          this.settle(obj, target, 0);
          await sw.rise(obj, () => {
            this.flying.delete(id);
            this.settle(obj, target, 0.45);
          });
        }));
        continue;
      }
      if (this.spotlightFor(obj, state)) tasks.push(this.commanderCast(obj, zoneChanged ? before.zone : 'Stack', target));
      else if (zoneChanged && obj.state.zone === 'Stack') tasks.push(this.fly(obj, before.zone, obj.state.zone, target));
      // on the stack without being seen to leave anywhere in sight (a copy of a spell, one cast from a library's
      // hidden top): it appears in its place in the stack's fan
      else if (obj.state.zone === 'Stack' && !before && !this.flying.has(id)) this.intoStackFan(obj, target);
      else if (zoneChanged) tasks.push(this.fly(obj, before.zone, obj.state.zone, target));
      else if (fromLibrary.has(id)) tasks.push(this.fly(obj, 'Library' as ZoneName, obj.state.zone, target));
      else if (!this.flying.has(id)) {
        // (a neighbour of a card playing out its exit waits for it to be gone, then closes up)
        const c = obj.state;
        if (!before && c.token && c.zone === 'Battlefield' && c.controller != null && exits.has(c.controller)) {
          // a token made in that row (Beast Within's beast) appears once the card it replaces is gone
          obj.root.visible = false;
          this.flying.add(id);
          tasks.push(rowsFree.then(() => {
            this.flying.delete(id);
            const p = this.layout.get(id) ?? target;
            this.settle(obj, p, 0);
            obj.root.visible = true;
            gsap.fromTo(obj.root.scale, { x: 0.01, y: 0.01, z: 0.01 }, { x: p.scale, y: p.scale, z: p.scale, duration: 0.35 / this.timeScale, ease: 'back.out(2)' });
          }));
        } else if (before && c.zone === 'Battlefield' && c.controller != null && exits.has(c.controller)) {
          this.flying.add(id);
          tasks.push(rowsFree.then(() => {
            this.flying.delete(id);
            this.settle(obj, this.layout.get(id) ?? target, 0.35);
          }));
        } else this.settle(obj, target, before ? 0.28 : 0);
      }
    }
    void Promise.all(exitTasks).then(() => releaseRows());

    tasks.push(this.playEvents(msg.events, snapshots).finally(releaseDeaths));
    if (prev) this.resolutions(prev, state, msg.events, snapshots);
    this.refreshHighlights();
    this.refreshArrows();
    this.refreshSpeedMarks(state);
    await Promise.all(tasks);
    await this.reseatIfDue();
  }

  // ---- down to two: the table closes up into a duel ---------------------------------------------------

  /** A game that began with three or four, down to you and one other, still going, not yet a duel. */
  private duelDue(state: GameState): boolean {
    if (this.reseatDone || state.gameOver || state.players.length <= 2) return false;
    const left = state.players.filter((p) => !p.lost);
    return left.length === 2 && left.some((p) => p.id === this.localId);
  }

  /** Once the last defeat has played out and settled a moment, close the table up into a duel (reseat). */
  private async reseatIfDue(): Promise<void> {
    if (!this.state || !this.duelDue(this.state)) return;
    await Promise.all([...this.collapsing]);
    await new Promise((r) => setTimeout(r, RESEAT_PAUSE_MS / this.timeScale));
    const state = this.state;
    if (!state || !this.duelDue(state)) return;
    this.reseatDone = true;
    await this.reseat(state);
  }

  /**
   * The table closes up into a duel. The two left turn and slide from where they sat into the duel's seats (one at
   * your side swings round to face you; one across draws in) and everything of theirs comes along, cards, piles,
   * plates and all, every frame; their mats travel and reshape into the duel's two; the lost players' mats shrink
   * away and what marks their defeat heals over (the ritual's scar closes, the enclave's grave sinks and its crows
   * fly off; the shoals' mats just go under), their plates fade; the camera glides to the duel's view, and the
   * long grass parts round the mats as they come. All on one ease, so it reads as one movement.
   */
  private async reseat(state: GameState): Promise<void> {
    const seconds = RESEAT_SECONDS / this.timeScale;
    const game = this.games;
    const before = seatsFor(state, this.localId);
    const survivors = new Set(state.players.filter((p) => !p.lost).map((p) => p.id));
    const leaving = new Set(state.players.filter((p) => p.lost).map((p) => p.id));
    const fromMats = this.stage.tableMatsShown();
    if (fromMats.length !== before.length) fromMats.splice(0, fromMats.length, ...tableMats(state, this.localId));
    const duelState: GameState = { ...state, players: state.players.filter((p) => survivors.has(p.id)) };
    const duelSeats = seatsFor(duelState, this.localId);
    const duelMats = tableMats(duelState, this.localId);
    // each mat, in today's order, to where it ends up: a survivor's to its duel mat, a lost player's shrinking
    // away into its own middle
    const toMats = before.map((seat, i) => {
      const k = duelSeats.findIndex((d) => d.player.id === seat.player.id);
      if (k >= 0) return duelMats[k];
      const m = fromMats[i];
      const cx = (m.x + m.z) / 2;
      const cz = (m.y + m.w) / 2;
      return new THREE.Vector4(cx, cz, cx, cz);
    });
    const fromCircle = this.stage.tableCircle();
    const env = this.stage.environment();
    const remnants = before.flatMap((seat, i) => {
      if (!leaving.has(seat.player.id)) return [];
      if (env === 'ritual') return [this.collapse.close(fromMats[i], seconds * 0.85)];
      if (env === 'selesnya') return [this.vines.lowerGrave(fromMats[i], seconds * 0.7)];
      return [];
    });
    // nothing on the table mid-tween: from here every frame puts each card where its seat has got to
    for (const obj of this.cards.values()) {
      if (obj.root.parent !== this.stage.scene || this.flying.has(obj.id)) continue;
      gsap.killTweensOf(obj.root.position);
      gsap.killTweensOf(obj.root.scale);
      gsap.killTweensOf(obj.root.quaternion);
    }
    // the camera may want a moment to come back to the whole table first
    const lead = this.onReseat?.(seconds) ?? 0;
    if (lead > 0) await new Promise((r) => setTimeout(r, lead * 1000));
    // a new game began meanwhile
    if (this.games !== game) return;
    seating.morph = { t: 0, survivors, leaving };
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
    const st = { t: 0 };
    const finished = await new Promise<boolean>((resolve) => {
      this.reseatTween = gsap.to(st, {
        t: 1,
        duration: seconds,
        ease: 'power2.inOut',
        onInterrupt: () => resolve(false),
        onUpdate: () => {
          const t = st.t;
          if (seating.morph) seating.morph.t = t;
          // a survivor's mat rides with its seat (its middle swinging round with the cards on it) and reshapes from
          // the seat's old proportions to the duel's on the way; a lost player's shrinks into its own middle
          const centres = matCentres(this.state ?? state, this.localId);
          const mats = fromMats.map((m, i) => {
            const to = toMats[i];
            if (!survivors.has(before[i].player.id)) return new THREE.Vector4(lerp(m.x, to.x, t), lerp(m.y, to.y, t), lerp(m.z, to.z, t), lerp(m.w, to.w, t));
            const c = centres[i];
            const hw = lerp(m.z - m.x, to.z - to.x, t) / 2;
            const hd = lerp(m.w - m.y, to.w - to.y, t) / 2;
            return new THREE.Vector4(c.x - hw, c.z - hd, c.x + hw, c.z + hd);
          });
          this.stage.setTableShape(mats, { x: lerp(fromCircle.x, DUEL_CIRCLE.x, t), z: lerp(fromCircle.z, DUEL_CIRCLE.z, t), r: lerp(fromCircle.r, DUEL_CIRCLE.r, t) });
          this.followSeats(state);
        },
        onComplete: () => resolve(true),
      });
    });
    this.reseatTween = null;
    if (!finished) return;
    await Promise.all(remnants);
    if (this.games !== game || !this.state) return;

    // a duel: the lost have no seats now, and what's left is laid out the duel's way (an opponent's hand up at
    // the top of the screen, as in any duel)
    const lost = this.stage.matLost();
    seating.morph = null;
    for (const id of leaving) seating.out.add(id);
    const now = this.state ?? state;
    const order = seatsFor(now, this.localId);
    this.stage.setMatLostAll(order.map((seat) => lost[before.findIndex((b) => b.player.id === seat.player.id)] ?? 0));
    this.stage.setTableLayout(tableMats(now, this.localId), DUEL_CIRCLE);
    this.stage.setMatColors(matIdentities(now, this.localId));
    this.layout = computeLayout(now, this.localId, this.layoutOpts());
    for (const [id, obj] of this.cards) {
      const p = this.layout.get(id);
      if (p && !this.flying.has(id)) this.settle(obj, p, 0.6);
    }
    this.updateLibraries(now);
    this.updateHandZones();
    this.refreshArrows();
    this.onReseated?.();
  }

  /** Mid-reseat: every card on the table, and every library, where its seat has got to this frame. */
  private followSeats(state: GameState): void {
    const now = this.state ?? state;
    this.layout = computeLayout(now, this.localId, this.layoutOpts());
    for (const [id, obj] of this.cards) {
      const p = this.layout.get(id);
      if (!p || p.space !== 'table' || obj.root.parent !== this.stage.scene) continue;
      if (this.flying.has(id) || this.buried.has(id)) continue;
      obj.root.position.copy(p.pos);
      obj.root.quaternion.setFromEuler(p.rot);
      obj.root.scale.setScalar(p.scale);
    }
    this.updateLibraries(now);
    this.refreshArrows();
  }

  /**
   * Spells and abilities that left the stack: their colours fly from the source to each target (damage
   * has its own bolt), and an untargeted spell blooms over its caster's side of the table.
   */
  private resolutions(prev: GameState, state: GameState, events: GameEvent[], snaps: Map<number, Snapshot>): void {
    const still = new Set(state.stack.map((x) => x.id));
    const damaged = new Set<string>();
    for (const e of events) {
      if (e.event === 'CardDamaged') damaged.add(`c${(e.card as Ref)?.card}`);
      if (e.event === 'PlayerDamaged') damaged.add(`p${(e.target as Ref)?.player}`);
    }
    for (const item of prev.stack) {
      if (still.has(item.id) || item.source == null) continue;
      const colors = state.cards[item.source]?.colors ?? prev.cards[item.source]?.colors;
      const from = this.effectOrigin(item.source, snaps.get(item.source));
      let aimed = false;
      for (const t of item.targets) {
        if (t?.card != null && !damaged.has(`c${t.card}`)) {
          const to = this.layoutWorld(t.card);
          if (from && to) void this.magic.bolt(from, to, colors, 0.45 / this.timeScale, item.ability ? 0.6 : 1);
          aimed = true;
        } else if (t?.player != null && !damaged.has(`p${t.player}`)) {
          const to = this.playerArrowEnd(t.player);
          if (from && to) void this.magic.bolt(from, to, colors, 0.45 / this.timeScale, item.ability ? 0.6 : 1);
          aimed = true;
        } else if (t) {
          aimed = true;
        }
      }
      if (!aimed && !item.ability && item.controller != null) {
        const card = state.cards[item.source];
        // permanents get their entrance on landing; this is for instants and sorceries
        if (card && card.zone !== 'Battlefield' && card.zone !== 'Stack') {
          const seat = seatFrames(state, this.localId).find((f) => f.playerId === item.controller);
          if (seat) this.magic.burst(seat.center.clone().setY(0.2), colors, 1.1);
        }
      }
    }
  }

  /** Re-place everything without animation pacing (hover, selection changes). */
  relayout(duration = 0.18): void {
    if (!this.state) return;
    this.updateHandZones();
    this.layout = computeLayout(this.state, this.localId, this.layoutOpts());
    for (const [id, obj] of this.cards) {
      const t = this.layout.get(id);
      if (t && !this.flying.has(id)) this.settle(obj, t, duration);
    }
    this.placeAbilityCards(Math.max(duration, 0.3));
  }

  /** The room for the stack's fan changed: its cards move together (nothing else does). */
  replaceStack(): void {
    if (!this.state?.stack.length) return;
    const fan = stackFanLayout(this.state.stack, this.stackDocked, this.stackFrame());
    for (const item of this.state.stack) {
      const p = fan.get(item.id);
      const obj = !isAbilityItem(item) ? this.cards.get(item.source!) : undefined;
      if (!p || !obj || obj.state.zone !== 'Stack' || this.flying.has(obj.id)) continue;
      this.layout.set(obj.id, p);
      this.settle(obj, p, 0.3);
    }
    this.placeAbilityCards(0.3);
    this.refreshArrows();
  }

  /** Where the stack's top card goes, as CSS pixels from the top (set by the HUD's owner: Hud.stackTop). */
  stackTop: ((leftPx: number, height: number, usual: number) => number) | null = null;
  /** the frame the stack's cards were last sent to, and the one wanted last frame (its top edge) */
  private stackPlacedTop = NaN;
  private stackWantedTop = NaN;

  /**
   * Where the stack's top card goes for this window, in the camera's units at its depth: against the right edge
   * (STACK_EDGE_PX), STACK_TOP from the top, unless a badge or the prompt below would be covered.
   */
  private stackFrame(): StackFrame {
    const cam = this.stage.camera;
    const halfH = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * -STACK_FAN.anchor.z;
    const halfW = halfH * cam.aspect;
    const w = window.innerWidth, h = window.innerHeight;
    const right = (1 - (2 * STACK_EDGE_PX) / w) * halfW;
    const cardW = ((CARD_W * STACK_FAN.scale) / (2 * halfW)) * w;
    const cardH = ((CARD_H * STACK_FAN.scale) / (2 * halfH)) * h;
    const usual = STACK_TOP * h;
    const topPx = this.stackTop?.(w - STACK_EDGE_PX - cardW, cardH, usual) ?? usual;
    return { right, top: (1 - (2 * topPx) / h) * halfH };
  }

  /**
   * Every frame, once the badges are placed: they move with the camera (and grow notes), so the stack's place can change
   * after its cards were sent there. They move once it has come to rest, rather than chasing it.
   */
  followStackRoom(): void {
    const stack = this.state?.stack;
    if (!stack?.length || this.stackDocked) return;
    // a spell still on its way there is placed again once it lands
    if (stack.some((it) => !isAbilityItem(it) && it.source != null && this.flying.has(it.source))) {
      this.stackPlacedTop = NaN;
      return;
    }
    const { top } = this.stackFrame();
    const still = Math.abs(top - this.stackWantedTop) < 0.005;
    this.stackWantedTop = top;
    if (still && !(Math.abs(top - this.stackPlacedTop) < 0.02)) this.replaceStack();
  }

  /** The whole Stack list opened or closed in the panel: the fan moves aside for it, or comes back. */
  setStackListOpen(open: boolean): void {
    if (open === this.stackListOpen) return;
    this.stackListOpen = open;
    const docked = open || (this.state ? this.fanCoversPick(this.state) : false);
    if (docked === this.stackDocked) return;
    this.stackDocked = docked;
    this.relayout(0.3);
    this.refreshArrows();
  }

  /**
   * Whether the fan would cover a card on the battlefield you're asked to pick (Arena's stack docks itself when it
   * would cover what a choice needs): it moves aside until the choice is made. Never when one of the stack's own
   * cards can be picked (a counterspell's target).
   */
  private fanCoversPick(state: GameState): boolean {
    const picks = [...this.selection.cards, ...this.selection.targets.map((t) => t?.card).filter((x): x is number => x != null)];
    if (picks.length === 0 || state.stack.length === 0) return false;
    if (picks.some((id) => state.cards[id]?.zone === 'Stack')) return false;
    const fan = stackFanLayout(state.stack, false, this.stackFrame());
    if (fan.size === 0) return false;
    // the fan's extent on screen, from its cards' corners
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const corner = new THREE.Vector3();
    for (const p of fan.values()) {
      const m = this.targetWorld(p);
      for (const [cx, cy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const s = this.toScreen(corner.set((cx * CARD_W) / 2, (cy * CARD_H) / 2, 0).applyMatrix4(m));
        x0 = Math.min(x0, s.x); x1 = Math.max(x1, s.x); y0 = Math.min(y0, s.y); y1 = Math.max(y1, s.y);
      }
    }
    for (const id of picks) {
      if (state.cards[id]?.zone !== 'Battlefield') continue;
      const w = this.layoutWorld(id) ?? this.cardWorld(id);
      if (!w) continue;
      const s = this.toScreen(w);
      if (s.x > x0 - 30 && s.x < x1 + 30 && s.y > y0 - 30 && s.y < y1 + 30) return true;
    }
    return false;
  }

  /**
   * Abilities and triggers on the stack get cards of their own in the fan: one that has just gone on comes out of
   * its source (when that's in sight), one that has left fades away; the rest take their places.
   */
  private syncAbilityCards(state: GameState, prev: GameState | null): void {
    const live = new Set<number>();
    for (const item of state.stack) {
      if (!isAbilityItem(item)) continue;
      live.add(item.id);
      if (this.abilityCards.has(item.id)) continue;
      const card = new AbilityCard(item, item.source != null ? state.cards[item.source] : undefined);
      this.abilityCards.set(item.id, card);
      const rig = this.stage.cameraRig;
      rig.add(card.root);
      const p = stackFanLayout(state.stack, this.stackDocked, this.stackFrame()).get(item.id);
      if (!p) continue;
      // from its source on the table, if we can see it; else it grows in place
      const src = item.source != null ? this.cards.get(item.source) : undefined;
      if (prev && src?.root.visible && src.root.parent) {
        rig.updateWorldMatrix(true, false);
        card.root.position.copy(rig.worldToLocal(src.root.getWorldPosition(new THREE.Vector3())));
        card.root.quaternion.setFromEuler(p.rot);
        card.root.scale.setScalar(0.35);
      } else {
        card.root.position.copy(p.pos);
        card.root.quaternion.setFromEuler(p.rot);
        card.root.scale.setScalar(0.01);
      }
    }
    for (const [id, card] of this.abilityCards) {
      if (live.has(id)) continue;
      this.abilityCards.delete(id);
      gsap.killTweensOf(card.root.scale);
      gsap.killTweensOf(card.root.position);
      gsap.to(card.root.scale, { x: 0.01, y: 0.01, z: 0.01, duration: 0.25 / this.timeScale, ease: 'power2.in', onComplete: () => card.dispose() });
    }
    this.placeAbilityCards(0.45);
  }

  /** Each ability card to its place in the fan. */
  private placeAbilityCards(duration: number): void {
    if (!this.state) return;
    const frame = this.stackFrame();
    this.stackPlacedTop = frame.top;
    const fan = stackFanLayout(this.state.stack, this.stackDocked, frame);
    const d = duration / this.timeScale;
    for (const [id, card] of this.abilityCards) {
      const p = fan.get(id);
      if (!p) continue;
      const root = card.root;
      gsap.killTweensOf(root.position);
      gsap.killTweensOf(root.scale);
      gsap.killTweensOf(root.quaternion);
      gsap.to(root.position, { x: p.pos.x, y: p.pos.y, z: p.pos.z, duration: d, ease: 'power2.out' });
      gsap.to(root.scale, { x: p.scale, y: p.scale, z: p.scale, duration: d, ease: 'back.out(1.4)' });
      const q = new THREE.Quaternion().setFromEuler(p.rot);
      gsap.to(root.quaternion, { x: q.x, y: q.y, z: q.z, w: q.w, duration: d, ease: 'power2.out' });
    }
  }

  /** The stack item a picked card in the fan stands for (an ability's card, or a spell's own card), else null. */
  stackItemAtPick(pickId: number): number | null {
    const itemId = abilityItemOf(pickId);
    if (itemId != null) return this.abilityCards.has(itemId) ? itemId : null;
    if (this.state?.cards[pickId]?.zone !== 'Stack') return null;
    return this.state.stack.find((x) => x.source === pickId && !isAbilityItem(x))?.id ?? null;
  }

  /** Whether the stack's fan is showing its top card (not moved aside, not empty, the card not still on its way). */
  stackFanShown(): boolean {
    const top = this.state?.stack[0];
    if (!top || this.stackDocked) return false;
    const root = isAbilityItem(top) ? this.abilityCards.get(top.id)?.root : top.source != null ? this.cards.get(top.source)?.root : undefined;
    if (!root?.visible || root.parent !== this.stage.cameraRig) return false;
    return isAbilityItem(top) || (!this.flying.has(top.source!) && this.cards.get(top.source!)?.state.zone === 'Stack');
  }

  /** The stack item an ability card stands for, from the id picking reports for it (null for anything else). */
  abilityAt(pickId: number): { item: StackItem; card: CardState | null; kind: string; text: string } | null {
    const itemId = abilityItemOf(pickId);
    const a = itemId != null ? this.abilityCards.get(itemId) : undefined;
    if (!a) return null;
    return { item: a.item, card: a.item.source != null ? this.state?.cards[a.item.source] ?? null : null, kind: a.kind, text: a.text };
  }

  /**
   * Hand hit zones cover exactly where each card rests (as if nothing were hovered), so hovering never
   * reshuffles which card is under the pointer, and the table just above the hand stays clickable.
   * The popped-up card itself is hit-tested separately while it's hovered.
   */
  private updateHandZones(): void {
    const me = this.state?.players.find((p) => p.id === this.localId);
    const hand = new Set(me?.zones.Hand ?? []);
    for (const [id, zone] of this.handZones) {
      if (!hand.has(id)) {
        zone.removeFromParent();
        this.handZones.delete(id);
      }
    }
    if (!this.state || hand.size === 0) return;
    const rest = computeLayout(this.state, this.localId, { ...this.layoutOpts(), hoveredHand: null });
    for (const id of hand) {
      const p = rest.get(id);
      if (!p) continue;
      let zone = this.handZones.get(id);
      if (!zone) {
        zone = new THREE.Mesh(this.zoneGeo, this.zoneMat);
        zone.userData.cardId = id;
        this.stage.cameraRig.add(zone);
        this.handZones.set(id, zone);
      }
      zone.position.copy(p.pos);
      zone.rotation.copy(p.rot);
      zone.scale.setScalar(p.scale);
      zone.position.z += 0.001 * p.order;
    }
  }

  /**
   * A hand card dragged sideways takes the fan slot nearest it (rig-space x) and the rest slide over to
   * make room. The order sticks for the rest of the game; new cards join at the right.
   */
  moveHandCard(id: number, x: number): void {
    const me = this.state?.players.find((p) => p.id === this.localId);
    if (!me) return;
    const order = this.handOrder.filter((h) => me.zones.Hand.includes(h));
    for (const h of me.zones.Hand) if (!order.includes(h)) order.push(h);
    const from = order.indexOf(id);
    if (from < 0) return;
    const to = nearestHandSlot(order.length, x);
    if (to === from) return;
    order.splice(from, 1);
    order.splice(to, 0, id);
    this.handOrder = order;
    this.relayout(0.16);
  }

  /** The player picked up a hand card: stop layout from moving it and stand it upright. */
  beginDrag(id: number): void {
    const obj = this.cards.get(id);
    if (!obj) return;
    this.flying.add(id);
    gsap.killTweensOf(obj.root.position);
    gsap.killTweensOf(obj.root.scale);
    gsap.killTweensOf(obj.root.quaternion);
    const q0 = obj.root.quaternion.clone();
    const st = { t: 0 };
    gsap.to(st, { t: 1, duration: 0.12, onUpdate: () => { obj.root.quaternion.slerpQuaternions(q0, new THREE.Quaternion(), st.t); } });
  }

  /** Dropped: a played card waits for the engine to move it; otherwise it slides back into the fan. */
  endDrag(id: number, played: boolean): void {
    this.flying.delete(id);
    const obj = this.cards.get(id);
    const p = this.layout.get(id);
    if (!obj || !p) return;
    if (!played) this.settle(obj, p, 0.22);
    // if the engine refuses the play, the next update (or this fallback) returns the card
    else setTimeout(() => { if (this.isLocalHand(id) && !this.flying.has(id)) this.settle(obj, this.layout.get(id) ?? p, 0.25); }, 600);
  }

  handZoneMeshes(): THREE.Object3D[] {
    return [...this.handZones.values()];
  }

  private visibleCardIds(state: GameState): Set<number> {
    const ids = new Set<number>();
    for (const p of state.players) {
      for (const z of ['Battlefield', 'Graveyard', 'Exile', 'Command', 'Hand'] as const) p.zones[z].forEach((id) => ids.add(id));
      if (p.zones.LibraryTop != null) ids.add(p.zones.LibraryTop);
    }
    for (const s of state.stack) if (s.source != null && !s.ability) ids.add(s.source);
    return ids;
  }

  // ---- placement helpers --------------------------------------------------------------------------

  private parentFor(space: Placement['space']): THREE.Object3D {
    return space === 'rig' ? this.stage.cameraRig : this.stage.scene;
  }

  private targetWorld(p: Placement): THREE.Matrix4 {
    const m = new THREE.Matrix4().compose(p.pos, new THREE.Quaternion().setFromEuler(p.rot), new THREE.Vector3(p.scale, p.scale, p.scale));
    if (p.space === 'rig') {
      this.stage.cameraRig.updateWorldMatrix(true, false);
      m.premultiply(this.stage.cameraRig.matrixWorld);
    }
    return m;
  }

  /** A spell that arrived on the stack unseen grows into its place in the stack's fan. */
  private intoStackFan(obj: CardObject, p: Placement): void {
    gsap.killTweensOf(obj.root.scale);
    this.settle(obj, p, 0);
    obj.root.visible = true;
    obj.root.scale.setScalar(0.01);
    gsap.to(obj.root.scale, { x: p.scale, y: p.scale, z: p.scale, duration: 0.25 / this.timeScale, ease: 'back.out(1.6)' });
  }

  /** Tween a card to its placement within its current space (reflow, tap, hover). */
  private settle(obj: CardObject, p: Placement, duration: number): void {
    if (obj.disposed) return;
    if (this.buried.has(obj.id)) return;
    obj.setSpace(p.space === 'table');
    const parent = this.parentFor(p.space);
    if (obj.root.parent !== parent) parent.attach(obj.root);
    const root = obj.root;
    gsap.killTweensOf(root.position);
    gsap.killTweensOf(root.scale);
    if (duration <= 0) {
      root.position.copy(p.pos);
      root.quaternion.setFromEuler(p.rot);
      root.scale.setScalar(p.scale);
      return;
    }
    const d = duration / this.timeScale;
    gsap.to(root.position, { x: p.pos.x, y: p.pos.y, z: p.pos.z, duration: d, ease: 'power2.out' });
    gsap.to(root.scale, { x: p.scale, y: p.scale, z: p.scale, duration: d, ease: 'power2.out' });
    const q0 = root.quaternion.clone();
    const q1 = new THREE.Quaternion().setFromEuler(p.rot);
    if (q0.angleTo(q1) > 0.001) {
      const st = { t: 0 };
      gsap.killTweensOf(root.quaternion);
      gsap.to(st, { t: 1, duration: d, ease: 'power2.out', onUpdate: () => { root.quaternion.slerpQuaternions(q0, q1, st.t); } });
    }
  }

  /** Arc a card from where it is (in world space) to its new zone. */
  private fly(obj: CardObject, from: ZoneName | null, to: ZoneName | null, p: Placement, override?: number): Promise<void> {
    const key = `${from}>${to}`;
    if (obj.disposed) return Promise.resolve();
    const duration = (override ?? MOVE_TIME[key] ?? DEFAULT_MOVE) / this.timeScale;
    const root = obj.root;
    this.flying.add(obj.id);
    this.stage.scene.attach(root);
    gsap.killTweensOf(root.position);
    gsap.killTweensOf(root.scale);

    const startPos = root.position.clone();
    const startQuat = root.quaternion.clone();
    const startScale = root.scale.x;
    const end = new THREE.Vector3();
    const endQuat = new THREE.Quaternion();
    const endScaleV = new THREE.Vector3();
    this.targetWorld(p).decompose(end, endQuat, endScaleV);

    const lift = key === 'Hand>Battlefield' ? 3 : 2.5 + startPos.distanceTo(end) * 0.12;
    const mid = startPos.clone().lerp(end, 0.5);
    mid.y = Math.max(startPos.y, end.y) + lift;
    const curve = new THREE.QuadraticBezierCurve3(startPos, mid, end);
    const trailColor = colorFor(obj.state.colors);
    const st = { t: 0 };
    const reveal = key === 'Library>Hand' && p.space === 'rig';
    const pan = this.panOf(startPos);
    if (to === 'Stack' && from !== 'Stack') sfx.cast(obj.state.colors, pan);
    else if (to === 'Hand') sfx.draw(pan, p.space !== 'rig');

    const landed = new Promise<void>((resolve) => {
      gsap.to(st, {
        t: 1,
        duration,
        // a commander arriving from the stack drops onto the table instead of settling (see the thunk below)
        ease: key === 'Stack>Battlefield' && obj.state.commander ? 'power3.in' : EASE[key] ?? 'power2.inOut',
        onUpdate: () => {
          // a card headed for the screen (hand, stack) chases its slot if the camera is moving
          if (p.space === 'rig') {
            this.targetWorld(p).decompose(end, endQuat, endScaleV);
            curve.v2.copy(end);
            curve.v1.copy(startPos).lerp(end, 0.5).setY(Math.max(startPos.y, end.y) + lift);
          }
          root.position.copy(curve.getPoint(Math.min(1, st.t)));
          root.quaternion.slerpQuaternions(startQuat, endQuat, Math.min(1, st.t));
          root.scale.setScalar(startScale + (endScaleV.x - startScale) * st.t);
          if (p.space === 'table') keepAbove(root, end.y);
          if (to === 'Stack' || from === 'Stack') {
            this.fx.trail(root.position, trailColor, 0.22);
            this.magic.trail(root.position, obj.state.colors, 0.8);
          }
        },
        onComplete: () => {
          this.flying.delete(obj.id);
          if (this.landings.get(obj.id) === landed) this.landings.delete(obj.id);
          // gone while it flew (a token bounced to a hand, which then ceased to exist, dissolves mid-flight and is
          // disposed before it lands): it stays gone, not re-attached half-drawn where it was headed
          if (obj.disposed) return resolve();
          obj.setSpace(p.space === 'table');
          this.parentFor(p.space).attach(root);
          root.position.copy(p.pos);
          root.quaternion.setFromEuler(p.rot);
          root.scale.setScalar(p.scale);
          if (to === 'Battlefield') {
            const s = obj.state;
            if (s.land) sfx.land(this.panOf(end));
            else sfx.etb(s.colors, s.power ?? 0, this.panOf(end));
            this.fx.etb(end, colorFor(s.colors), p.scale * (s.creature ? 1 : 0.7));
            // anything cast arrives in its colours; bigger creatures make a bigger entrance
            if (!s.land && from === 'Stack') this.magic.burst(end, s.colors, s.creature ? 0.8 + Math.min(0.8, (s.power ?? 0) / 6) : 0.65);
            if (s.commander && from === 'Stack') this.commanderLands(end, s.colors, p.scale);
            else if (s.creature && (s.power ?? 0) >= 5) this.stage.addShake(0.35);
          }
          else if (to === 'Graveyard' || to === 'Exile' || to === 'Command') sfx.place(this.panOf(end));
          if (reveal) obj.body.position.set(0, 0, 0);
          resolve();
        },
      });
      if (reveal) {
        // a drawn card lifts toward the player, pauses, then drops into the fan
        gsap.fromTo(obj.body.position, { z: 0 }, { z: 2.2, duration: duration * 0.5, yoyo: true, repeat: 1, ease: 'sine.inOut' });
      }
    });
    this.landings.set(obj.id, landed);
    return landed;
  }

  /**
   * Whether a card gets the commander spotlight now: a commander whose cast just completed (it's on the stack
   * as a spell, so paid for: Forge moves a card to the stack before its costs are paid, and the player may
   * still cancel), once per cast, with effects on.
   */
  private spotlightFor(obj: CardObject, state: GameState): boolean {
    const s = obj.state;
    if (!s.commander || !s.visible || s.zone !== 'Stack' || this.spotlit.has(obj.id) || settings.particles === 'off') return false;
    if (!state.stack.some((x) => x.source === obj.id && !x.ability)) return false;
    this.spotlit.add(obj.id);
    return true;
  }

  /**
   * A commander is cast: it rises to the middle of the screen and holds there for a moment while a waterfall
   * of light pours down behind it and the screen's fringes darken (Spotlight), then goes on to the stack.
   */
  private async commanderCast(obj: CardObject, from: ZoneName | null, target: Placement): Promise<void> {
    const hold: Placement = { space: 'rig', pos: SPOT_POS.clone(), rot: new THREE.Euler(0, 0, 0, 'YXZ'), scale: SPOT_SCALE, faceUp: true, order: 2000 };
    sfx.commander(obj.state.colors);
    await this.fly(obj, from, 'Stack', hold, 0.6);
    // held: reflows leave it be until it moves on
    this.flying.add(obj.id);
    const colors = obj.state.colors;
    const glint = new THREE.Vector3();
    let acc = 0;
    const stopGlints = this.stage.onTick((dt) => {
      // glints drift down the light, a few a frame
      acc += dt * 26;
      for (; acc >= 1; acc--) this.magic.trail(this.spotlight.randomPointInLight(glint), colors, 0.5);
    });
    // it breathes a little while it's held
    const breathe = gsap.to(obj.body.position, { z: 0.35, duration: 0.75, yoyo: true, repeat: 1, ease: 'sine.inOut' });
    await this.spotlight.play(colors, 1.5 / this.timeScale);
    stopGlints();
    breathe.kill();
    obj.body.position.set(0, 0, 0);
    this.flying.delete(obj.id);
    if (obj.state.zone !== 'Stack') return;
    await this.fly(obj, 'Stack', 'Stack', this.layout.get(obj.id) ?? target, 0.45);
  }

  /** A commander lands on the battlefield: a heavy thunk, a beat of slow motion, a small shake and a burst. */
  private commanderLands(at: THREE.Vector3, colors: string | undefined, scale: number): void {
    sfx.thunk(this.panOf(at), colors);
    this.hitStop(0.12);
    this.stage.addShake(0.42);
    this.fx.etb(at, colorFor(colors), scale * 1.5);
  }

  /**
   * A player lost: their mat collapses into magma and cools to a scar (Collapse, five seconds), and
   * everything of theirs on the table sinks and burns away into it.
   */
  private playerLost(pid: number, state: GameState): Promise<void> {
    if (this.stage.environment() === 'selesnya') return this.overgrown(pid, state);
    const done = this.lostMat(pid, state, true);
    for (const obj of this.cards.values()) {
      const s = obj.state;
      // their cards on the table (not anyone's hand, which lives in screen space)
      if ((s.owner !== pid && s.controller !== pid) || obj.root.parent !== this.stage.scene || this.buried.has(obj.id)) continue;
      // down with the plate it stands on: tipping as the plate lets go, burning away as it goes under
      const at = obj.root.position;
      if (this.stage.environment() !== 'ritual') {
        // the shoals (a stand-in until their own defeat): the cards fade away as the tide takes the mat
        this.buried.set(obj.id, this.fadeAway(obj, 0.3 + Math.random() * 1.2));
        continue;
      }
      const { release, under } = this.collapse.plateTiming(at.x, at.z);
      this.buried.set(obj.id, this.sink(obj, release, under - release));
    }
    const lib = this.libraries.get(pid);
    if (lib) {
      gsap.to(lib.position, {
        y: lib.position.y - 3, duration: 1.3, delay: 0.6, ease: 'power2.in',
        onComplete: () => void (lib.visible = false),
      });
    }
    this.collapsing.add(done);
    void done.finally(() => this.collapsing.delete(done));
    return done;
  }

  /**
   * A player lost in the enclave: vines burst from the ground and drag everything of theirs under (VineDefeat), and
   * once the board has gone their bed of moss withers.
   */
  private overgrown(pid: number, state: GameState): Promise<void> {
    // The brambles arch over what they seize, as high as it stands, so only what rests on the table is seized: a
    // card caught in the air (flying between zones as the loss lands, or held up anywhere off the table) once
    // drew an arch reaching up to the camera. Those fade away where they are instead. Flyers come down to the
    // table first, so the brambles bind them on the ground rather than arching over their hover.
    const seized: CardObject[] = [];
    const faded: Promise<void>[] = [];
    let landing = false;
    for (const obj of this.cards.values()) {
      const s = obj.state;
      if ((s.owner !== pid && s.controller !== pid) || obj.root.parent !== this.stage.scene || this.buried.has(obj.id)) continue;
      const aloft = this.flying.has(obj.id) || obj.root.position.y > LOST_RESTING_Y;
      if (aloft) {
        const fade = this.fadeAway(obj, 0);
        this.buried.set(obj.id, fade);
        faded.push(fade);
        continue;
      }
      if (s.flying && s.zone === 'Battlefield') landing = true;
      obj.grounded = true;
      seized.push(obj);
    }
    // each seized card's going under, settled once the brambles have it
    const settles = seized.map(() => {
      let settle!: () => void;
      const p = new Promise<void>((resolve) => (settle = resolve));
      return { p, settle };
    });
    seized.forEach((obj, i) => this.buried.set(obj.id, settles[i].p));
    const gone = new Promise<void>((resolve) => {
      setTimeout(() => {
        const targets: VineTarget[] = seized.map((obj) => ({ obj: obj.root, wobble: obj.body, consume: (v) => obj.setDissolve(v, '#8fd050') }));
        const lib = this.libraries.get(pid);
        if (lib?.visible) targets.push({ obj: lib });
        const each = this.vines.play(targets, this.matOf(pid, state));
        seized.forEach((_, i) => void (each[i] ?? Promise.resolve()).then(settles[i].settle));
        void Promise.all(each).then(() => resolve());
      }, landing ? LANDING_MS : 0);
    });
    // the moss withers round the grave as the board goes under
    const regrown = new Promise<void>((resolve) => {
      setTimeout(() => void this.lostMat(pid, state, true).then(resolve), 2400 + (landing ? LANDING_MS : 0));
    });
    const done = Promise.all([gone, ...faded, regrown]).then(() => undefined);
    this.collapsing.add(done);
    void done.finally(() => this.collapsing.delete(done));
    return done;
  }

  /** A player's mat as a world box (tableMats), if they have a seat. */
  private matOf(pid: number, state: GameState): THREE.Vector4 | undefined {
    const i = seatsFor(state, this.localId).findIndex((s) => s.player.id === pid);
    return i < 0 ? undefined : tableMats(state, this.localId)[i];
  }

  /** The collapse (or, with animate false, its scar) on a player's mat. */
  private lostMat(pid: number, state: GameState, animate: boolean): Promise<void> {
    const i = seatsFor(state, this.localId).findIndex((s) => s.player.id === pid);
    const mat = tableMats(state, this.localId)[i];
    if (!mat) return Promise.resolve();
    // joined after a loss in the enclave: its grave is already there
    if (!animate && this.stage.environment() === 'selesnya') this.vines.grave(mat, false);
    // the basilica's carpet burns away (the floor shader), cinders rising off it as it goes
    // ...and the fortress's sparring ring is scorched the same way
    const burns = this.stage.environment() === 'orzhov' || this.stage.environment() === 'boros';
    if (animate && burns) this.cinders(mat, 4.5);
    if (this.stage.environment() !== 'ritual') return this.stage.setMatLost(i, animate ? (burns ? 4.5 : 4) : 0);
    if (!animate) {
      this.collapse.scar(mat);
      return Promise.resolve();
    }
    return this.collapse.play(mat);
  }

  /**
   * Cinders off a burning carpet (the basilica): over the burn, embers lift from all across the mat and drift up on
   * the heat, cooling from orange to dull red as they rise, and small tongues of flame lick up while it's alight.
   */
  private cinders(mat: THREE.Vector4, seconds: number): void {
    const r = (a: number, b: number) => a + Math.random() * (b - a);
    const t0 = performance.now();
    const add = this.magic.add;
    const tick = () => {
      const t = (performance.now() - t0) / 1000 / seconds;
      if (t > 1.15) return;
      // most while the fire is at its height, a few still lifting off the ash after
      const n = Math.round(14 * Math.sin(Math.PI * Math.min(1, t)) + 2);
      for (let k = 0; k < n; k++) {
        const x = r(mat.x, mat.z), z = r(mat.y, mat.w);
        add.emit({ pos: new THREE.Vector3(x, 0.15, z), vel: new THREE.Vector3(r(-0.4, 0.4), r(0.9, 2.4), r(-0.4, 0.4)), frame: Frame.Dot, color: Math.random() < 0.5 ? '#ffd27a' : '#ff9a3a', colorEnd: '#4a1206', size: r(0.08, 0.2), life: r(1.4, 2.8), drag: 0.6, gravity: -0.35, sway: 0.9, fadeIn: 0.08 });
        if (t < 0.85 && Math.random() < 0.35) {
          add.emit({ pos: new THREE.Vector3(r(mat.x, mat.z), 0.1, r(mat.y, mat.w)), vel: new THREE.Vector3(0, r(1.2, 2.2), 0), frame: Frame.Flame, color: '#ffcf6a', colorEnd: '#ff3a10', size: r(0.5, 0.95), life: r(0.35, 0.65), rot: r(-0.3, 0.3), grow: 0.5, drag: 2, fadeIn: 0.05 });
        }
      }
      this.stage.wake();
      setTimeout(tick, 60);
    };
    tick();
  }

  /** A card on a lost mat in the Blender arenas or the shoals sinks a little and dissolves in the environment's colour. */
  private fadeAway(obj: CardObject, delay: number): Promise<void> {
    gsap.killTweensOf(obj.root.position);
    const st = { v: 0 };
    const tint = envInfo(this.stage.environment()).fade;
    return new Promise((resolve) => {
      gsap.to(obj.root.position, { y: obj.root.position.y - 0.4, duration: 2.2, delay, ease: 'sine.in' });
      gsap.to(st, {
        v: 1, duration: 1.6, delay: delay + 0.5, ease: 'power1.in',
        onUpdate: () => obj.setDissolve(st.v, tint),
        onComplete: () => {
          obj.root.visible = false;
          resolve();
        },
      });
    });
  }

  /** A card on a collapsing mat drops with the ground, burning away as it goes. */
  private sink(obj: CardObject, delay: number, fall = 1.2): Promise<void> {
    gsap.killTweensOf(obj.root.position);
    const st = { v: 0 };
    return new Promise((resolve) => {
      gsap.to(obj.root.position, { y: obj.root.position.y - 3, duration: fall + 1.0, delay, ease: 'power2.in' });
      gsap.to(obj.root.rotation, { z: obj.root.rotation.z + (Math.random() - 0.5) * 0.35, duration: fall + 1.0, delay, ease: 'power1.in' });
      gsap.to(st, {
        v: 1, duration: 0.9, delay: delay + fall * 0.75, ease: 'power1.in',
        onUpdate: () => obj.setDissolve(st.v, '#ff7a2a'),
        onComplete: () => {
          obj.root.visible = false;
          resolve();
        },
      });
    });
  }

  /** Resolves when every collapse under way has finished (the game-over screen waits for them). */
  settled(): Promise<void> {
    return Promise.all([...this.collapsing]).then(() => undefined);
  }

  /** A new card appears: drawn from its library, created as a token, or revealed from hiding. True if it starts on the library. */
  private spawn(obj: CardObject, c: CardState, prev: GameState | null): boolean {
    const p = computeLayout(this.state!, this.localId, this.layoutOpts()).get(c.id);
    const lib = c.owner != null && prev && c.zone !== 'Library' ? this.libraryTop(c.owner) : null;
    if (p && lib && (c.zone === 'Hand' || (!c.token && c.zone !== 'Command'))) {
      // start on top of the library, then fly (the revealed top card itself just turns over where it lies)
      this.stage.scene.add(obj.root);
      obj.root.position.copy(lib);
      obj.root.rotation.set(-Math.PI / 2, 0, 0, 'YXZ');
      obj.root.scale.setScalar(0.7);
      obj.update(c);
      return true;
    }
    if (p) {
      this.parentFor(p.space).add(obj.root);
      obj.root.position.copy(p.pos);
      obj.root.quaternion.setFromEuler(p.rot);
      obj.root.scale.setScalar(c.token ? 0.01 : p.scale);
      if (c.token && prev) sfx.token(this.panOf(obj.root.getWorldPosition(new THREE.Vector3())));
      if (c.token) gsap.to(obj.root.scale, { x: p.scale, y: p.scale, z: p.scale, duration: 0.35 / this.timeScale, ease: 'back.out(2)' });
    } else {
      this.stage.scene.add(obj.root);
    }
    return false;
  }

  /** A card left every zone we draw (library, or out of the game): send it home and drop it. */
  private async vanish(obj: CardObject, prev: GameState | null, snap?: Snapshot, slainBy?: string): Promise<void> {
    this.cards.delete(obj.id);
    // a lost player's cards leave the game into their collapsing mat, not back to their library
    const buried = this.buried.get(obj.id);
    if (buried) {
      await buried;
      obj.dispose();
      return;
    }
    const owner = obj.state.owner;
    const lib = owner != null ? this.libraryTop(owner) : null;
    const wasOnField = snap?.zone === 'Battlefield';
    if (obj.state.token || obj.state.effect) {
      // tokens (and effects) never go home: burn away on the battlefield, or just fade from wherever they ended up
      if (wasOnField) {
        const pos = new THREE.Vector3().setFromMatrixPosition(snap!.world);
        this.fx.death(pos, obj.root.scale.x);
        sfx.death(this.panOf(pos));
        if (slainBy != null) this.ghosts.spawn(pos, slainBy, obj.root.scale.x, this.timeScale);
      }
      await this.dissolve(obj, wasOnField ? 0.55 : 0.3, '#ff8a3a');
      obj.dispose();
      return;
    }
    if (lib && prev) {
      const p: Placement = { space: 'table', pos: lib, rot: new THREE.Euler(-Math.PI / 2, 0, 0, 'YXZ'), scale: 0.6, faceUp: false, order: 0 };
      await this.fly(obj, snap?.zone ?? null, 'Library' as ZoneName, p, 0.6);
    }
    obj.dispose();
  }

  private dissolve(obj: CardObject, duration: number, edge: string): Promise<void> {
    const st = { v: 0 };
    return new Promise((resolve) =>
      gsap.to(st, { v: 1, duration: duration / this.timeScale, ease: 'power1.in', onUpdate: () => obj.setDissolve(st.v, edge), onComplete: resolve }),
    );
  }

  /** A targeted exile: the void's hand takes it from where it stood (cardFx), then it appears on its exile pile. */
  private async exileThenPlace(obj: CardObject, target: Placement): Promise<void> {
    this.flying.add(obj.id);
    await this.cardFx.exile(obj);
    this.flying.delete(obj.id);
    this.settle(obj, target, 0);
    gsap.fromTo(obj.root.scale, { x: 0.01, y: 0.01, z: 0.01 }, { x: target.scale, y: target.scale, z: target.scale, duration: 0.25 / this.timeScale, ease: 'back.out(2)' });
  }

  /** how fast the Rift's tornadoes cross the table (units a second) */
  private static readonly RIFT_SPEED = 16;

  /** An overloaded Cyclonic Rift: tornadoes from the caster's side across every other player's and away. */
  private riftTornadoes(caster: number, state: GameState): Promise<void> {
    const frames = seatFrames(state, this.localId);
    const from = frames.find((f) => f.playerId === caster)?.center;
    if (!from) return Promise.resolve();
    const toward = frames.filter((f) => f.playerId !== caster).map((f) => f.center);
    return this.cardFx.rift(from, toward.length ? toward : [from.clone().add(new THREE.Vector3(0, 0, -20))], Table.RIFT_SPEED);
  }

  /** A card the Rift returns: caught up when a tornado reaches it, spun, then off to its owner's hand. */
  private async riftSwept(obj: CardObject, caster: number, state: GameState, from: ZoneName, target: Placement): Promise<void> {
    this.flying.add(obj.id);
    const origin = seatFrames(state, this.localId).find((f) => f.playerId === caster)?.center;
    const at = obj.root.getWorldPosition(new THREE.Vector3());
    const delay = origin ? Math.min(2.5, at.clone().setY(0).distanceTo(origin.clone().setY(0)) / Table.RIFT_SPEED) : 0.2;
    await this.cardFx.swept(obj, delay + 0.15);
    this.flying.delete(obj.id);
    await this.fly(obj, from, obj.state.zone, target);
  }

  /** Battlefield → graveyard: burn away where it stood, then fade in on the graveyard pile. */
  private async dieThenPlace(obj: CardObject, snap: Snapshot, slainBy?: string, cause?: FxCause): Promise<void> {
    const pos = new THREE.Vector3().setFromMatrixPosition(snap.world);
    this.flying.add(obj.id);
    // destroyed by a spell aimed at it: green rakes it with a phantasmal claw, black throws two daggers into it (both
    // colours: either, at random); the marks stay on it as it burns away
    let clear: (() => void) | null = null;
    if (cause?.targeted && cause.api === 'Destroy') {
      const g = cause.colors.includes('G'), b = cause.colors.includes('B');
      const which = g && b ? (Math.random() < 0.5 ? 'claw' : 'daggers') : g ? 'claw' : b ? 'daggers' : null;
      if (which === 'claw') clear = await this.cardFx.claw(obj);
      else if (which === 'daggers') {
        const from = this.effectOrigin(cause.source) ?? (cause.controller != null ? this.playerArrowEnd(cause.controller) : null) ?? pos.clone().setY(6);
        clear = await this.cardFx.daggers(obj, from);
      }
    }
    this.fx.death(pos, obj.root.scale.x);
    sfx.death(this.panOf(pos));
    // killed by a spell or effect (not in combat): its little ghost rises in the colours of what killed it (not when
    // the claw or daggers have already shown it)
    if (slainBy != null && !clear) this.ghosts.spawn(pos, slainBy, obj.root.scale.x, this.timeScale);
    await this.dissolve(obj, 0.65, '#ff7a2a');
    clear?.();
    const p = this.layout.get(obj.id);
    this.flying.delete(obj.id);
    if (!p) {
      // nowhere to go (a token that ceased to exist): it's gone
      this.cards.delete(obj.id);
      obj.dispose();
      return;
    }
    this.settle(obj, p, 0);
    obj.setDissolve(0);
    gsap.fromTo(obj.root.scale, { x: 0.01, y: 0.01, z: 0.01 }, { x: p.scale, y: p.scale, z: p.scale, duration: 0.25, ease: 'back.out(2)' });
  }

  private collectDeaths(e: GameEvent, snaps: Map<number, Snapshot>, deaths: Set<number>): void {
    if (e.event !== 'CardChangeZone') return;
    const card = (e.card as Ref)?.card;
    const from = (e.from as { zone?: string } | null)?.zone;
    const to = (e.to as { zone?: string } | null)?.zone;
    if (card != null && from === 'Battlefield' && to === 'Graveyard' && typeof e.slain === 'string') this.slain.set(card, e.slain);
    if (card != null && from === 'Battlefield' && to === 'Graveyard' && snaps.get(card)?.zone === 'Battlefield') deaths.add(card);
  }

  // ---- events → effects ---------------------------------------------------------------------------

  private async playEvents(events: GameEvent[], snaps: Map<number, Snapshot>): Promise<void> {
    const s = this.state!;
    const jobs: Promise<void>[] = [];
    const combatHits: GameEvent[] = [];
    const spellHits: GameEvent[] = [];
    for (const e of events) {
      switch (e.event) {
        case 'PlayerDamaged':
        case 'CardDamaged':
          if (this.isCombatDamage(e)) combatHits.push(e);
          else spellHits.push(e);
          break;
        case 'PlayerLivesChanged': {
          const pid = (e.player as Ref)?.player;
          const diff = (e.newLives as number) - (e.oldLives as number);
          if (pid != null && diff > 0) {
            this.floatAtPlayer(pid, `+${diff}`, 'heal');
            const at = this.playerArrowEnd(pid);
            sfx.lifeGain(at ? this.panOf(at) : 0);
          }
          // life lost without damage (drain, paying life): damage shows its own number
          const damaged = events.some((d) => d.event === 'PlayerDamaged' && (d.target as Ref)?.player === pid);
          if (pid != null && diff < 0 && !damaged) {
            this.floatAtPlayer(pid, `−${-diff}`, 'damage');
            this.onPlayerHit?.(pid, -diff);
            const at = this.playerArrowEnd(pid);
            if (at) {
              this.magic.burst(at, 'B', 0.3);
              sfx.lifeLoss(-diff, this.panOf(at));
            }
          }
          break;
        }
        case 'CardChangeZone': {
          const card = (e.card as Ref)?.card;
          const from = (e.from as { zone?: string } | null)?.zone;
          const to = (e.to as { zone?: string } | null)?.zone;
          const snap = card != null ? snaps.get(card) : undefined;
          if (snap && from === 'Battlefield' && to === 'Exile') {
            const at = new THREE.Vector3().setFromMatrixPosition(snap.world);
            this.fx.exile(at);
            sfx.exile(this.panOf(at));
          }
          break;
        }
        // a spell countered (the bridge spots it: see Counters.java): the phantasmal palm, wherever the camera is
        case 'SpellCountered': {
          sfx.counterspell();
          if (settings.particles !== 'off') jobs.push(this.stage.counterPalm(settings.floorDetail === 'low'));
          break;
        }
        case 'ManaPool':
          this.manaMoves(e, snaps);
          break;
        case 'TurnBegan': {
          const pid = (e.turnOwner as Ref)?.player;
          const name = s.players.find((p) => p.id === pid)?.name;
          if (name) this.banner(pid === this.localId ? 'Your turn' : `${name}'s turn`);
          if (name) (pid === this.localId ? sfx.yourTurn() : sfx.opponentTurn());
          break;
        }
        case 'SpellAbilityCast': {
          const si = e.si as Ref;
          const item = s.stack.find((x) => x.id === si?.stack);
          if (item?.source != null && item.ability) {
            const src = this.cards.get(item.source);
            if (src) jobs.push(this.pulse(src));
          }
          // an opponent's spell holds the table so the player can read it
          if (item?.source != null && !item.ability && item.controller !== this.localId && this.onOpponentCast) {
            const card = s.cards[item.source];
            const who = s.players.find((p) => p.id === item.controller)?.name ?? 'Opponent';
            // a commander gets the spotlight instead (commanderCast)
            if (card?.visible && !(card.commander && settings.particles !== 'off')) jobs.push(this.onOpponentCast(card, who));
          }
          break;
        }
      }
    }
    if (combatHits.length) jobs.push(this.combat(combatHits));
    // one source hitting many things at once (Blasphemous Act, Earthquake) lands everywhere together;
    // a burn spell or two still flies its bolt to each target
    const bySource = new Map<string, GameEvent[]>();
    for (const e of spellHits) {
      const key = String((e.source as Ref)?.card ?? 'none');
      bySource.set(key, [...(bySource.get(key) ?? []), e]);
    }
    for (const group of bySource.values()) {
      if (group.length >= 3) jobs.push(this.sweep(group));
      else for (const e of group) jobs.push(this.spellDamage(e, snaps));
    }
    await Promise.all(jobs);
  }

  /**
   * Combat damage comes from an attacking or blocking creature. Forge flags it on player damage but not on
   * creature damage, so that's read from the source; anything else (a sweeper, a burn spell) is spell damage.
   */
  isCombatDamage(e: GameEvent): boolean {
    if (e.event === 'PlayerDamaged') return !!e.combat;
    if (e.event !== 'CardDamaged') return false;
    const src = (e.source as Ref)?.card;
    const c = src != null ? this.state?.cards[src] : undefined;
    return !!c && c.zone === 'Battlefield' && (!!c.attacking || !!c.blocking);
  }

  /** Damage from one source to many targets at once: every target is struck together, one sound, one punch. */
  private async sweep(hits: GameEvent[]): Promise<void> {
    const srcId = (hits[0].source as Ref)?.card;
    const colors = srcId != null ? (this.cards.get(srcId)?.state.colors ?? this.state?.cards[srcId]?.colors) : undefined;
    let biggest = 0;
    const centre = new THREE.Vector3();
    let n = 0;
    for (const e of hits) {
      const amount = e.amount as number;
      const targetPlayer = (e.target as Ref)?.player;
      const targetCard = (e.card as Ref)?.card;
      const at = targetPlayer != null ? this.playerArrowEnd(targetPlayer) : targetCard != null ? this.cardWorld(targetCard) : null;
      if (!at) continue;
      biggest = Math.max(biggest, amount);
      centre.add(at);
      n++;
      this.magic.burst(at, colors, 0.7);
      this.magic.wound(at, amount, null, targetPlayer != null);
      if (targetPlayer != null) {
        this.floatAtPlayer(targetPlayer, `−${amount}`, 'damage', amount >= 4);
        this.playerHit(targetPlayer, amount, at, null);
      } else if (targetCard != null) {
        this.floatAtCard(targetCard, `−${amount}`);
        this.cards.get(targetCard)?.hurt();
      }
    }
    if (n === 0) return;
    centre.multiplyScalar(1 / n);
    sfx.hit(biggest, false, this.panOf(centre));
    this.stage.punch(Math.min(1, biggest / 6));
    this.stage.addShake(Math.min(1, 0.3 + n * 0.04));
    await new Promise((r) => setTimeout(r, 650 / this.timeScale));
  }

  /**
   * Combat damage, staged so each blow registers: attackers wind up, then strike one engagement at a
   * time (an attacker and its blocker clash together), with a hit-stop and shockwave on every contact.
   * Combat is never rushed to clear the animation backlog.
   */
  private async combat(hits: GameEvent[]): Promise<void> {
    const ts = Math.min(this.timeScale, 1.15);
    const slots = new Map<string, number>();
    const strikes: Promise<void>[] = [];
    const struck = new Set<number>();
    const lunging: CardObject[] = [];
    for (const e of hits) {
      const srcId = (e.source as Ref)?.card;
      const src = srcId != null ? this.cards.get(srcId) : undefined;
      if (src && srcId != null && !struck.has(srcId) && !this.flying.has(srcId)) lunging.push(src);
    }
    // what each blow costs in life: the engine's real loss (doubled by Bloodletter, say) shared out over the
    // blows in proportion to their damage, so the plate and the number over the player agree with the total
    const toPlayer = new Map<number, { damage: number; dealt: number; shown: number; held?: { value: number; base: number } }>();
    for (const e of hits) {
      const pid = (e.target as Ref)?.player;
      if (pid == null) continue;
      const t = toPlayer.get(pid) ?? { damage: 0, dealt: 0, shown: 0, held: this.lifeShown.get(pid) };
      t.damage += e.amount as number;
      toPlayer.set(pid, t);
    }
    const lostIn = new Map([...toPlayer].map(([pid, t]) => [pid, t.held && t.held.value > t.held.base ? t.held.value - t.held.base : null]));
    const lifeLost = (pid: number, amount: number): number => {
      const t = toPlayer.get(pid);
      const lost = lostIn.get(pid);
      // no held total (or no life lost, as with infect): the damage is all there is to show
      if (!t || lost == null || t.damage <= 0) return amount;
      t.dealt += amount;
      const upTo = Math.round((lost * t.dealt) / t.damage);
      const share = upTo - t.shown;
      t.shown = upTo;
      return share;
    };

    // wind-up: everyone about to strike rears back together
    await Promise.all(lunging.map((o) => this.windUp(o, ts)));

    for (const e of hits) {
      const srcId = (e.source as Ref)?.card;
      const amount = e.amount as number;
      const targetCard = (e.card as Ref)?.card;
      const targetPlayer = (e.target as Ref)?.player;
      const src = srcId != null ? this.cards.get(srcId) : undefined;
      const targetPos = targetCard != null ? this.cardWorld(targetCard) : targetPlayer != null ? this.playerArrowEnd(targetPlayer) : null;
      if (!targetPos) continue;
      // one slot per engagement: attacker↔blocker pairs share a slot, each unblocked attacker gets its own
      const key = targetCard != null && srcId != null ? [srcId, targetCard].sort().join('-') : `p${srcId}`;
      if (!slots.has(key)) slots.set(key, slots.size);
      const delay = (slots.get(key)! * 0.42) / ts;
      const srcPos = src ? src.root.getWorldPosition(new THREE.Vector3()) : null;
      const onHit = () => {
        const heavy = Math.min(1, amount / 6);
        this.fx.impact(targetPos, targetPlayer != null ? '#ff5a3a' : '#ffb35a', Math.min(10, amount * 1.3));
        this.fx.shockwave(targetPos, targetPlayer != null ? '#ff6a3a' : '#ffc36a', heavy);
        // the striker's colours burst on contact, and the blow draws blood
        if (src) this.magic.burst(targetPos, src.state.colors, 0.6 + heavy * 0.5);
        this.magic.wound(targetPos, amount, srcPos, targetPlayer != null);
        sfx.hit(amount, targetPlayer != null, this.panOf(targetPos));
        this.hitStop(0.1 + heavy * 0.12);
        if (amount >= 4) this.stage.punch(heavy);
        if (targetPlayer != null) {
          const lost = lifeLost(targetPlayer, amount);
          this.showLifeLoss(targetPlayer, lost);
          if (lost > 0) this.floatAtPlayer(targetPlayer, `−${lost}`, 'damage', true);
          this.stage.addShake(Math.min(1.1, 0.25 + lost * 0.08));
          this.playerHit(targetPlayer, lost, targetPos, srcPos);
        } else if (targetCard != null) {
          this.floatAtCard(targetCard, `−${amount}`, true);
          const t = this.cards.get(targetCard);
          if (t) {
            t.hurt();
            this.wobble(t);
            if (srcPos) this.knock(t, srcPos, amount);
            const ang = srcPos ? Math.atan2(targetPos.x - srcPos.x, targetPos.z - srcPos.z) + 0.6 : Math.random() * 6;
            this.magic.slash(targetPos, 2.2 + Math.min(1.5, amount * 0.2), ang);
          }
          this.stage.addShake(Math.min(0.6, 0.1 + amount * 0.05));
        }
      };
      if (src && srcId != null && !struck.has(srcId) && !this.flying.has(srcId)) {
        struck.add(srcId);
        strikes.push(this.wait(delay).then(() => this.lunge(src, targetPos, src.state.power ?? amount, onHit, ts)));
      } else {
        strikes.push(this.wait(delay + 0.3 / ts).then(onHit));
      }
    }
    await Promise.all(strikes);
    // every blow has landed: the plates show the engine's own totals again (unless a later combat
    // damage step is already holding one back)
    for (const [pid, t] of toPlayer) {
      if (t.held && this.lifeShown.get(pid) === t.held) this.lifeShown.delete(pid);
    }
    // let the damage sink in before anything dies
    await this.wait(0.55 / ts);
  }

  private showLifeLoss(pid: number, amount: number): void {
    const shown = this.lifeShown.get(pid);
    if (shown) {
      shown.value -= amount;
      shown.at = performance.now();
    }
  }

  /** The state as the plates should show it: life totals already reflect blows that have visibly landed. */
  shownState(): GameState | null {
    const s = this.state;
    if (!s || this.lifeShown.size === 0) return s;
    const now = performance.now();
    return {
      ...s,
      players: s.players.map((p) => {
        const shown = this.lifeShown.get(p.id);
        // safety: never hold a guess for long if the engine's total somehow doesn't move
        if (!shown || now - shown.at > 6000) return p;
        return { ...p, life: shown.value };
      }),
    };
  }

  private wait(seconds: number): Promise<void> {
    return new Promise((r) => (seconds > 0 ? gsap.delayedCall(seconds, r) : r()));
  }

  /**
   * A moment of slow motion on contact: everything animated drops to a crawl and eases back.
   * Runs on wall-clock time; a tween would itself be slowed by the time scale it is restoring.
   */
  private hitStop(seconds: number): void {
    const tl = gsap.globalTimeline;
    const t0 = performance.now();
    this.hitStopToken = t0;
    const tick = () => {
      if (this.hitStopToken !== t0) return void gsap.ticker.remove(tick);
      const k = Math.min(1, (performance.now() - t0) / (seconds * 1000));
      tl.timeScale(0.12 + 0.88 * k * k);
      if (k >= 1) gsap.ticker.remove(tick);
    };
    gsap.ticker.add(tick);
  }

  private hurtFlash(strength: number): void {
    const el = document.createElement('div');
    el.className = 'hurt-vignette';
    document.getElementById('hud')!.appendChild(el);
    gsap.timeline({ onComplete: () => el.remove() }).to(el, { opacity: 0.6 + strength * 0.4, duration: 0.08 }).to(el, { opacity: 0, duration: 0.7, ease: 'power1.in' });
  }

  private windUp(obj: CardObject, ts: number): Promise<void> {
    return new Promise((resolve) => {
      gsap.to(obj.body.position, { z: 1.1, duration: 0.32 / ts, ease: 'power2.out', onComplete: resolve });
    });
  }

  private lunge(obj: CardObject, target: THREE.Vector3, power: number, onHit: () => void, ts = this.timeScale): Promise<void> {
    const { strike, ret } = strikeTiming(power);
    const body = obj.body;
    const origin = obj.root.getWorldPosition(new THREE.Vector3());
    // the body layer moves in the card's local frame; aim it by converting the world offset
    const worldTarget = origin.clone().lerp(target, 0.78);
    sfx.whoosh(this.panOf(origin));
    const local = obj.root.worldToLocal(worldTarget.clone());
    local.z = 0;
    return new Promise((resolve) => {
      gsap
        .timeline({ onComplete: resolve })
        .to(body.position, { x: -local.x * 0.1, y: -local.y * 0.1, z: 1.4, duration: 0.16 / ts, ease: 'power2.out' })
        .to(body.position, { x: local.x, y: local.y, z: 1.2, duration: (strike * 1.15) / ts, ease: 'power3.in', onComplete: onHit })
        // hold at contact, then drift back
        .to(body.position, { x: local.x * 0.92, y: local.y * 0.92, duration: 0.14 / ts, ease: 'power1.out' })
        .to(body.position, { x: 0, y: 0, z: 0, duration: (ret * 1.2) / ts, ease: 'power2.inOut' });
    });
  }

  /** A player takes damage: their plate recoils; for you, the whole picture lurches and reddens. */
  private playerHit(pid: number, amount: number, at: THREE.Vector3, blow: THREE.Vector3 | null): void {
    const heavy = Math.min(1, amount / 6);
    this.onPlayerHit?.(pid, amount);
    this.bleed(pid, amount, at, blow);
    const v = at.clone().project(this.stage.camera);
    const screen = { x: v.x * 0.5 + 0.5, y: v.y * 0.5 + 0.5 };
    if (pid === this.localId) {
      this.hurtFlash(heavy);
      this.stage.hitPulse(0.45 + heavy * 0.75, screen);
      this.stage.punch(0.4 + heavy * 0.6);
    } else {
      this.stage.hitPulse(0.15 + heavy * 0.35, screen);
    }
  }

  /**
   * Blood flung from a player who's been hit, the way the blow was going: in from the attacker, through them, and out
   * from behind their badge on the far side (`blow`: where it came from; null, a blast from no one place, all round).
   * The harder the blow, the more of it and the farther. Aimed on screen, since the badge is drawn over the table: each
   * drop comes down clear of it. Badges mostly stand at the edges, so where there's no floor straight behind one the
   * blood fans out to the sides, but never back at the attacker.
   */
  private bleed(pid: number, amount: number, from: THREE.Vector3, blow: THREE.Vector3 | null): void {
    const plate = this.plateRect?.(pid);
    const w = window.innerWidth, h = window.innerHeight;
    const s = this.toScreen(from);
    const half = plate && plate.width > 0 ? { x: plate.width / 2, y: plate.height / 2 } : { x: 50, y: 50 };
    const c = plate && plate.width > 0 ? { x: plate.left + half.x, y: plate.top + half.y } : s;
    // your hand covers the table below your own badge, and the row of buttons its top
    const floor = Math.max(this.plateRect?.(this.localId)?.bottom ?? h, c.y) + 8;
    const top = Math.min(52, c.y);
    const power = Math.min(1, amount / 10);
    const start = this.screenToTable(c, from);
    // table units a pixel covers there (measured toward the middle), so it looks the same however close the camera is
    const mid = Math.atan2(h * 0.45 - c.y, w / 2 - c.x);
    const unit = this.screenToTable({ x: c.x + Math.cos(mid) * 60, y: c.y + Math.sin(mid) * 60 }, from).distanceTo(start) / 60;
    const b = blow ? this.toScreen(blow) : null;
    const along = b && Math.hypot(c.x - b.x, c.y - b.y) > 1 ? Math.atan2(c.y - b.y, c.x - b.x) : null;
    /** how far from the badge's middle it ends, and the window does, that way */
    const clearAt = (dx: number, dy: number) => Math.min(half.x / Math.max(1e-3, Math.abs(dx)), half.y / Math.max(1e-3, Math.abs(dy)));
    const roomAt = (dx: number, dy: number) =>
      Math.min((dx > 0 ? w - 10 - c.x : c.x - 10) / Math.max(1e-3, Math.abs(dx)), (dy > 0 ? Math.min(h, floor) - c.y : c.y - top) / Math.max(1e-3, Math.abs(dy)));
    const big = 2 + Math.min(4, Math.floor(amount / 3));
    const drops: { x: number; z: number; size: number }[] = [];
    for (let i = 0; i < 12 + Math.min(22, Math.round(amount * 2)); i++) {
      const heavy = i < big;
      const size = heavy ? 24 + Math.random() * (14 + 18 * power) : 5 + Math.random() * Math.random() * 18;
      // straight on with the blow if there's floor there, else wider and wider of it, up to square across
      for (let k = 0; k < 10; k++) {
        const a = along == null ? Math.random() * Math.PI * 2 : along + (Math.random() - Math.random()) * Math.min(1.6, 0.6 + k * 0.17);
        const dx = Math.cos(a), dy = Math.sin(a);
        const near = clearAt(dx, dy) + size * 0.6;
        const room = roomAt(dx, dy) - near;
        if (room < (heavy ? size * 0.7 : 6)) continue;
        const reach = near + Math.min(room, heavy ? 10 + Math.random() * (50 + 90 * power) : 6 + Math.random() * (110 + 200 * power));
        const to = this.screenToTable({ x: c.x + dx * reach, y: c.y + dy * reach }, from);
        drops.push({ x: to.x, z: to.z, size: size * unit });
        break;
      }
    }
    this.blood.fling(start, drops);
  }

  /** A card transforms (or flips): it turns edge-on, shows its other face, and flares in its colours. */
  private transform(obj: CardObject): void {
    const at = obj.root.getWorldPosition(new THREE.Vector3());
    const d = 0.22 / this.timeScale;
    gsap.timeline()
      .to(obj.body.scale, { x: 0.02, duration: d, ease: 'power2.in' })
      .to(obj.body.position, { z: 1.6, duration: d, ease: 'power2.out' }, 0)
      .to(obj.body.scale, { x: 1, duration: d * 1.4, ease: 'back.out(2)' })
      .to(obj.body.position, { z: 0, duration: d * 1.6, ease: 'power2.inOut' }, '<');
    gsap.delayedCall(d, () => {
      this.magic.burst(at, obj.state.colors, 1.3);
      this.fx.shockwave(at, colorFor(obj.state.colors), 1);
      sfx.etb(obj.state.colors, obj.state.power ?? 3, this.panOf(at));
      this.stage.addShake(0.3);
    });
  }

  /** A struck card rocks back, away from the blow, and springs upright. */
  private knock(obj: CardObject, from: THREE.Vector3, amount: number): void {
    const at = obj.root.getWorldPosition(new THREE.Vector3());
    const away = at.clone().sub(from).setY(0).normalize().multiplyScalar(2).add(at);
    const local = obj.root.worldToLocal(away);
    const len = Math.hypot(local.x, local.y) || 1;
    const k = Math.min(0.75, 0.25 + amount * 0.06);
    gsap.killTweensOf(obj.body.rotation, 'x,y');
    gsap.fromTo(obj.body.rotation, { x: (-local.y / len) * k, y: (local.x / len) * k }, { x: 0, y: 0, duration: 0.7 / this.timeScale, ease: 'elastic.out(1.1, 0.3)' });
  }

  private wobble(obj: CardObject): void {
    gsap.fromTo(obj.body.rotation, { z: 0.12 }, { z: 0, duration: 0.5 / this.timeScale, ease: 'elastic.out(1.2, 0.35)' });
  }

  private async pulse(obj: CardObject): Promise<void> {
    // a trigger from a card still on its way (an enters-the-battlefield ability) fires where it lands,
    // not mid-air or back at the stack
    const landing = this.landings.get(obj.id);
    if (landing) await landing;
    if (this.cards.get(obj.id) !== obj) return;
    return new Promise((resolve) => {
      gsap.fromTo(obj.body.position, { z: 0 }, { z: 0.9, duration: 0.18 / this.timeScale, yoyo: true, repeat: 1, ease: 'sine.out', onComplete: resolve });
      const at = obj.root.getWorldPosition(new THREE.Vector3());
      this.fx.flash(at, colorFor(obj.state.colors), 2, 0.4);
      this.magic.burst(at, obj.state.colors, 0.4);
      sfx.ability(obj.state.colors, this.panOf(at));
    });
  }

  private async spellDamage(e: GameEvent, snaps?: Map<number, Snapshot>): Promise<void> {
    const srcId = (e.source as Ref)?.card;
    const targetPlayer = (e.target as Ref)?.player;
    const targetCard = (e.card as Ref)?.card;
    const from = srcId != null ? this.effectOrigin(srcId, snaps?.get(srcId)) : null;
    const to = targetPlayer != null ? this.playerArrowEnd(targetPlayer) : targetCard != null ? this.cardWorld(targetCard) : null;
    const amount = e.amount as number;
    if (from && to) sfx.zap(this.cards.get(srcId!)?.state.colors, this.panOf(from));
    const colors = srcId != null ? (this.cards.get(srcId)?.state.colors ?? this.state?.cards[srcId]?.colors) : undefined;
    if (from && to) await this.magic.bolt(from, to, colors, 0.5 / this.timeScale, 0.8 + Math.min(0.8, amount / 6));
    if (to) sfx.hit(amount, targetPlayer != null, this.panOf(to));
    if (to) this.magic.wound(to, amount, from, targetPlayer != null);
    if (targetPlayer != null) {
      this.floatAtPlayer(targetPlayer, `−${amount}`, 'damage', amount >= 4);
      this.stage.addShake(Math.min(0.8, 0.1 + amount * 0.05));
      this.playerHit(targetPlayer, amount, to!, from);
    } else if (targetCard != null) {
      this.floatAtCard(targetCard, `−${amount}`);
      const t = this.cards.get(targetCard);
      if (t && from) {
        t.hurt();
        this.knock(t, from, amount);
      }
    }
  }

  /** Combat declarations and taps show up as card flags flipping; one sound per kind per update. */
  private stateSounds(prev: GameState, delta: Record<string, CardState>): void {
    let attack = false;
    let block: number | null = null;
    let tap: number | null = null;
    for (const [id, c] of Object.entries(delta)) {
      const was = prev.cards[id];
      if (!was || c.zone !== 'Battlefield' || was.zone !== 'Battlefield') continue;
      if (c.attacking && !was.attacking) attack = true;
      else if (c.blocking && !was.blocking) block = Number(id);
      else if (c.tapped && !was.tapped) tap = Number(id);
    }
    const panAt = (id: number) => {
      const w = this.cardWorld(id);
      return w ? this.panOf(w) : 0;
    };
    if (attack) sfx.attack();
    if (block != null) sfx.block(panAt(block));
    if (tap != null && !attack) sfx.tap(panAt(tap));
  }

  /** Stereo position for a world point: where it sits across the screen. */
  private panOf(world: THREE.Vector3): number {
    const v = world.clone().project(this.stage.camera);
    return Math.max(-1, Math.min(1, v.x)) * 0.6;
  }

  // ---- positions ----------------------------------------------------------------------------------

  /** the Stack as it was before the update being applied: where a spell that has just resolved sat */
  private stackBefore: StackItem[] = [];

  /**
   * Where a spell's or ability's effects start (its bolt to each target, its damage). A permanent or other card
   * in sight: from the card. A spell on the Stack, or just off it: from the table under its card in the stack's fan
   * (where it was when the update came); failing that, from its card in the Stack panel, else from its caster.
   */
  private effectOrigin(srcId: number, snap?: Snapshot): THREE.Vector3 | null {
    const obj = this.cards.get(srcId);
    const wasOnStack = snap?.zone === 'Stack' || obj?.state.zone === 'Stack';
    // a spell's own card in the stack's fan (as it was when the update came, if it has moved on since)
    if (snap?.zone === 'Stack' && snap.world && !this.stackDocked) return this.underScreen(new THREE.Vector3().setFromMatrixPosition(snap.world));
    const fanned = obj ? this.inStackFan(obj) : null;
    if (fanned) return fanned;
    if (wasOnStack) {
      const item = [...this.stackBefore, ...(this.state?.stack ?? [])].find((it) => it.source === srcId && !it.ability);
      const fromPanel = item ? this.stackArrowEnd(item.id) : null;
      if (fromPanel) return fromPanel;
      const caster = item?.controller ?? obj?.state.controller ?? this.state?.cards[srcId]?.controller;
      if (caster != null) return this.playerArrowEnd(caster);
    }
    if (snap) return new THREE.Vector3().setFromMatrixPosition(snap.world);
    return this.cardWorld(srcId);
  }

  cardWorld(id: number): THREE.Vector3 | null {
    const obj = this.cards.get(id);
    return obj ? obj.root.getWorldPosition(new THREE.Vector3()) : null;
  }

  /** What a card's status labels need from the table: players' names, and where the one who goaded it sits. */
  private statusContextFor(obj: CardObject): StatusContext {
    return {
      playerName: (pid) => this.state?.players.find((p) => p.id === pid)?.name ?? `P${pid + 1}`,
      goadAway: () => {
        const by = obj.state.goadedBy?.[0];
        const at = by != null ? this.playerWorld(by) : null;
        if (!at) return null;
        const local = obj.root.worldToLocal(at.clone());
        return new THREE.Vector2(-local.x, -local.y);
      },
    };
  }

  playerWorld(id: number): THREE.Vector3 | null {
    if (!this.state) return null;
    return avatarAnchor(this.state, this.localId, id);
  }

  /** Where a player's badge is on screen (set by the HUD's owner); arrows at a player end there. */
  badgeAt: ((id: number) => { x: number; y: number } | null) | null = null;
  /** The whole of a player's badge on screen, notes and all (set by the HUD's owner). */
  plateRect: ((id: number) => DOMRect | null) | null = null;

  /**
   * Where an arrow aimed at a player ends: on the table under their badge, which the HUD may have slid
   * away from their seat's anchor (pinned to a screen edge, nudged clear of another badge or the prompt).
   * Arrows lift their ends 0.3 above the point given, so the point is taken where the badge's ray meets
   * the plane 0.3 above the anchor and lowered by that, putting the tip exactly on the badge.
   */
  playerArrowEnd(id: number): THREE.Vector3 | null {
    const anchor = this.playerWorld(id);
    const at = this.badgeAt?.(id);
    if (!anchor || !at) return anchor;
    return this.screenToTable(at, anchor);
  }

  /** Where a colour of mana in a player's pool is on screen: its pip on their plate (set by the HUD's owner). */
  poolAt: ((playerId: number, color: string) => { x: number; y: number } | null) | null = null;
  /** A mote of mana reached a player's pool (the HUD's owner makes its pip glow). */
  onManaPooled: ((playerId: number, color: string) => void) | null = null;

  /**
   * Mana moving (the bridge's ManaFlow says what moved, from where, to what): made, each mana's mote leaves its
   * source for its player's pool; spent, it goes from the pool (or, still on its way there, turns in flight) into
   * the card of the spell or ability it pays for. Mana handed back by a cancelled cast returns from that card.
   * Spent on nothing we can point at, a mote still flying fades; one already in the pool just goes with its pip.
   */
  private manaMoves(e: GameEvent, snaps: Map<number, Snapshot>): void {
    const flow = e.flow as { id: number; color: string; from?: number; to?: number; refund?: boolean }[] | undefined;
    const pid = (e.player as Ref)?.player;
    if (!flow?.length || pid == null || settings.particles === 'off') return;
    const added = e.mode === 'Added';
    // a source making several at once (Sol Ring's two) sends them one after another
    const fromSource = new Map<number, number>();
    for (const m of flow) {
      const hue = ('WUBRG'.includes(m.color) && m.color.length === 1 ? m.color : 'C') as Hue;
      const pool: ManaTarget = () => this.manaPoolPoint(pid, m.color);
      const key = (added ? m.from : m.to) ?? -1;
      const nth = fromSource.get(key) ?? 0;
      fromSource.set(key, nth + 1);
      if (added) {
        const start = (m.from != null ? this.effectOrigin(m.from, snaps.get(m.from)) : null) ?? pool();
        if (!start) continue;
        this.manaFlow.emerge(m.id, hue, start, pool, { landing: 'pool', delay: nth * 0.09, glint: !m.refund, onLand: () => this.onManaPooled?.(pid, m.color) });
        continue;
      }
      const to = m.to != null ? this.manaTarget(m.to) : null;
      if (this.manaFlow.redirect(m.id, to, to ? 'card' : 'fade')) continue;
      if (!to) continue;
      const start = pool();
      if (start) this.manaFlow.emerge(m.id, hue, start, to, { landing: 'card', delay: nth * 0.07, glint: false });
    }
  }

  /** Where a mote of mana joins a player's pool: under its pip on screen, at the height of their seat (lifted as arrows are). */
  private manaPoolPoint(pid: number, color: string): THREE.Vector3 | null {
    const anchor = this.playerWorld(pid);
    if (!anchor) return null;
    const at = this.poolAt?.(pid, color) ?? this.badgeAt?.(pid);
    if (!at) return anchor;
    const p = this.screenToTable(at, anchor);
    // screenToTable lowers its point from the ray by an arrow's lift; the mote stays on the ray, right under the pip
    return p.setY(p.y + 0.3);
  }

  /**
   * Where mana spent on a card goes, followed as it moves: the card itself while it's in sight (on the table, or on
   * its way to the Stack), else its card in the Stack panel (effectOrigin), else its caster.
   */
  private manaTarget(id: number): ManaTarget {
    return () => {
      const obj = this.cards.get(id);
      // an opponent's spell paid for before it's shown leaving their hand (their hand is off the top of the screen):
      // toward them, until it moves to the Stack and the mote follows it there
      if (obj && obj.state.zone === 'Hand' && obj.state.controller != null && obj.state.controller !== this.localId) return this.playerArrowEnd(obj.state.controller);
      if (obj && obj.root.visible && obj.root.parent) return obj.root.getWorldPosition(new THREE.Vector3());
      return this.effectOrigin(id);
    };
  }

  /** Where a Stack item is on screen (set by the HUD's owner): its card in the Stack panel, or the panel's tab. */
  stackAt: ((itemId: number) => { x: number; y: number } | null) | null = null;

  /**
   * Where a tether from (or to) a Stack item starts: on the table under a spell's card in the stack's fan, else
   * under its card in the panel (an ability has no card of its own in the fan).
   */
  private stackArrowEnd(itemId: number): THREE.Vector3 | null {
    const item = [...(this.state?.stack ?? []), ...this.stackBefore].find((x) => x.id === itemId);
    const ability = this.abilityCards.get(itemId);
    if (ability && !this.stackDocked) return this.underScreen(ability.root.getWorldPosition(new THREE.Vector3()));
    const obj = item && !isAbilityItem(item) && item.source != null ? this.cards.get(item.source) : undefined;
    const fanned = obj ? this.inStackFan(obj) : null;
    if (fanned) return fanned;
    const at = this.stackAt?.(itemId);
    return at ? this.screenToTable(at, new THREE.Vector3(0, 0, 0)) : null;
  }

  /** On the table under a card in the stack's fan, when it's there and settled (null otherwise). */
  private inStackFan(obj: CardObject): THREE.Vector3 | null {
    if (this.stackDocked || obj.state.zone !== 'Stack' || !obj.root.visible || obj.root.parent !== this.stage.cameraRig || this.flying.has(obj.id)) return null;
    return this.underScreen(obj.root.getWorldPosition(new THREE.Vector3()));
  }

  /** On the table under where a point in the world shows on screen (for things held up by the camera). */
  private underScreen(world: THREE.Vector3): THREE.Vector3 {
    return this.screenToTable(this.toScreen(world), new THREE.Vector3(0, 0, 0));
  }

  /**
   * The point on the table (at the reference point's height) under a point on screen, raised arrows-wise:
   * arrows lift their ends 0.3, so the point is where the ray meets the plane 0.3 up, lowered by that,
   * putting the drawn end exactly under the screen point.
   */
  private screenToTable(at: { x: number; y: number }, anchor: THREE.Vector3): THREE.Vector3 {
    const cam = this.stage.camera;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((at.x / window.innerWidth) * 2 - 1, -(at.y / window.innerHeight) * 2 + 1), cam);
    const lift = 0.3;
    const hit = new THREE.Vector3();
    const camPos = cam.getWorldPosition(new THREE.Vector3());
    const reach = camPos.distanceTo(anchor);
    // a badge near the horizon would meet the table far off (or never): stop at the anchor's distance instead
    if (ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -(anchor.y + lift)), hit) && camPos.distanceTo(hit) < reach * 1.6) {
      return hit.setY(hit.y - lift);
    }
    return ray.ray.at(reach, hit).setY(hit.y - lift);
  }

  toScreen(world: THREE.Vector3): { x: number; y: number } {
    const v = world.clone().project(this.stage.camera);
    return { x: (v.x * 0.5 + 0.5) * window.innerWidth, y: (-v.y * 0.5 + 0.5) * window.innerHeight };
  }

  private floatAtPlayer(pid: number, text: string, kind: 'damage' | 'heal', big = false): void {
    // from the badge, wherever the HUD has put it (else from the seat)
    const w = this.playerWorld(pid);
    const s = this.badgeAt?.(pid) ?? (w ? this.toScreen(w) : null);
    if (!s) return;
    floatText(s.x, s.y - 40, text, kind, big);
  }

  private floatAtCard(id: number, text: string, big = false): void {
    const w = this.cardWorld(id);
    if (!w) return;
    const s = this.toScreen(w);
    floatText(s.x, s.y, text, 'damage', big);
  }

  private banner(text: string): void {
    const el = document.createElement('div');
    el.className = 'turn-banner';
    el.textContent = text;
    document.getElementById('hud')!.appendChild(el);
    gsap.fromTo(el, { opacity: 0, scale: 0.85 }, { opacity: 1, scale: 1, duration: 0.25, ease: 'back.out(2)' });
    gsap.to(el, { opacity: 0, duration: 0.4, delay: 0.9 / this.timeScale, onComplete: () => el.remove() });
  }

  // ---- libraries ----------------------------------------------------------------------------------

  /** Just above the top card of a player's library pile. */
  private libraryTop(pid: number): THREE.Vector3 | null {
    const s = this.state!;
    const count = s.players.find((p) => p.id === pid)?.zones.LibraryCount ?? 0;
    return libraryAnchor(s, this.localId, pid)?.setY(libraryHeight(count) + 0.03) ?? null;
  }

  /** top-of-library cards no longer shown, waiting to turn face down unless they're shown again first */
  private readonly topLeaving = new Map<number, number>();

  private concealLater(obj: CardObject): void {
    const wait = (): void => {
      const t = window.setTimeout(() => {
        if (this.flying.size > 0) return wait(); // updates wait for what's moving; so does this
        void this.turnOver(obj, false).then((done) => {
          if (done && this.topLeaving.get(obj.id) === t) this.dropTop(obj);
        });
      }, 600);
      this.topLeaving.set(obj.id, t);
    };
    wait();
  }

  /** A card that was about to be concealed is shown again (or has moved on): it stays. */
  private keepTop(obj: CardObject): void {
    const t = this.topLeaving.get(obj.id);
    if (t === undefined) return;
    window.clearTimeout(t);
    this.topLeaving.delete(obj.id);
    gsap.killTweensOf(obj.body.scale);
    obj.body.scale.x = 1;
    obj.update(obj.state);
  }

  private dropTop(obj: CardObject): void {
    window.clearTimeout(this.topLeaving.get(obj.id));
    this.topLeaving.delete(obj.id);
    gsap.killTweensOf(obj.body.scale);
    if (this.cards.get(obj.id) === obj) this.cards.delete(obj.id);
    obj.dispose();
  }

  /** Turn a card over where it lies, face up or face down. Resolves false when it was cut short. */
  private turnOver(obj: CardObject, up: boolean): Promise<boolean> {
    const s = obj.body.scale;
    const face = obj.state;
    const half = 0.14 / this.timeScale;
    const show = (faceUp: boolean): void => {
      // only the picture: the card's own state stays what the engine last said
      obj.update({ ...obj.state, visible: faceUp && face.visible });
      obj.state = face;
    };
    gsap.killTweensOf(s);
    show(!up);
    return new Promise((resolve) => {
      gsap.to(s, {
        x: 0.02, duration: half, ease: 'sine.in', onInterrupt: () => resolve(false),
        onComplete: () => {
          if (this.cards.get(obj.id) !== obj) return resolve(false);
          if (obj.state === face) show(up);
          gsap.to(s, { x: 1, duration: half, ease: 'sine.out', onInterrupt: () => resolve(false), onComplete: () => resolve(true) });
        },
      });
    });
  }

  private updateLibraries(state: GameState): void {
    for (const p of state.players) {
      let mesh = this.libraries.get(p.id);
      const anchor = libraryAnchor(state, this.localId, p.id);
      if (!anchor) continue;
      if (!mesh) {
        const side = new THREE.MeshStandardMaterial({ color: '#d9d2c0', roughness: 0.9 });
        const top = new THREE.MeshStandardMaterial({ map: cardBackTexture(), roughness: 0.55 });
        mesh = new THREE.Mesh(new THREE.BoxGeometry(CARD_W, 1, CARD_H), [side, side, top, side, side, side]);
        // Card Bling's sleeve on the top card, when the cards are 3D
        const sleeve = sleeveMaterial({ uDissolve: { value: 0 }, uEdge: { value: new THREE.Color() }, uPhase: { value: 0 } }, 0);
        sleeve.uniforms.uLit.value = 0.92;
        mesh.userData.tops = { printed: top, sleeve };
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.stage.scene.add(mesh);
        this.libraries.set(p.id, mesh);
      }
      const tops = mesh.userData.tops;
      const mats = mesh.material as THREE.Material[];
      // (your own library: Card Bling dresses your cards only)
      if (settings.cardStyle === '3d' && p.id === this.localId) {
        tops.sleeve.uniforms.uKind.value = SLEEVE_FOR_FINISH[settings.cardFinish];
        mats[2] = tops.sleeve;
      } else mats[2] = tops.printed;
      const local = p.id === this.localId;
      const scale = local ? 0.7 : 0.55;
      const height = libraryHeight(p.zones.LibraryCount);
      mesh.visible = p.zones.LibraryCount > 0 && !this.sunk.has(p.id);
      mesh.scale.set(scale, height, scale);
      mesh.position.set(anchor.x, height / 2, anchor.z);
      mesh.rotation.y = seatRotation(state, this.localId, p.id)?.rotY ?? 0;
    }
  }

  // ---- highlights & arrows ------------------------------------------------------------------------

  private layoutOpts(): { hoveredHand: number | null; handOrder: number[]; liftedHand: Set<number>; hoveredCommand: number | null; fanAround: number | null; stackDocked: boolean; stackFrame: StackFrame } {
    const picked = new Set(this.selection.chosen.map((r) => r?.card).filter((x): x is number => x != null));
    const fan = this.fanAround != null && this.state?.cards[this.fanAround]?.zone === 'Battlefield' ? this.fanAround : null;
    return { hoveredHand: this.hoveredHand, handOrder: this.handOrder, liftedHand: picked, hoveredCommand: this.hoveredCommand, fanAround: fan, stackDocked: this.stackDocked, stackFrame: this.stackFrame() };
  }

  /**
   * The pointer is on a card (or nothing): a pile of battlefield cards under it fans out into a row, so each land
   * or token in it can be tapped or picked on its own. Moving onto another card of the fanned row keeps it open;
   * leaving it closes it a moment later (crossing the small gaps between its cards doesn't). Returns whether the
   * layout changed.
   */
  hoverFan(id: number | null): boolean {
    const onField = id != null && this.state?.cards[id]?.zone === 'Battlefield' && this.cards.get(id)?.root.parent === this.stage.scene;
    if (onField) {
      clearTimeout(this.fanClose);
      if (this.fanAround === id || (this.fanAround != null && this.samePile(this.fanAround, id))) return false;
      this.fanAround = id;
      return this.inPile(id);
    }
    if (this.fanAround == null) return false;
    clearTimeout(this.fanClose);
    this.fanClose = window.setTimeout(() => {
      this.fanAround = null;
      this.relayout(0.16);
    }, 280);
    return false;
  }

  /** Whether a battlefield card shares its spot with others (a pile of the same land or token). */
  private inPile(id: number): boolean {
    const p = this.layout.get(id);
    if (!p) return false;
    for (const [other, q] of this.layout) if (other !== id && q.space === 'table' && Math.abs(q.pos.x - p.pos.x) < 1.2 && Math.abs(q.pos.z - p.pos.z) < 1.2 && this.state?.cards[other]?.zone === 'Battlefield') return true;
    return false;
  }

  /** Two cards in the same pile: same look, controller and tapped state (layout's stackKey). */
  private samePile(a: number, b: number): boolean {
    const ca = this.state?.cards[a];
    const cb = this.state?.cards[b];
    if (!ca || !cb) return false;
    return ca.controller === cb.controller && stackKey(ca, 0) != null && stackKey(ca, 0) === stackKey(cb, 0);
  }

  refreshHighlights(): void {
    const s = this.state;
    if (!s) return;
    const sel = this.selection;
    const chosen = new Set(sel.chosen.map((r) => r?.card).filter((x): x is number => x != null));
    const selectable = new Set(sel.cards);
    // Forge's London mulligan doesn't list its choices: every card in hand may go to the bottom
    if (this.prompt.input === 'InputLondonMulligan') {
      s.players.find((p) => p.id === this.localId)?.zones.Hand.forEach((id) => selectable.add(id));
    }
    const autoPay = new Set(sel.actionable.filter((id, i) => sel.actionable.indexOf(id) !== i));
    const actionable = new Set(sel.actionable);
    // a playable top of library (Forge's own scan doesn't look there)
    for (const p of s.players) if (p.zones.LibraryTopPlayable && p.zones.LibraryTop != null) actionable.add(p.zones.LibraryTop);
    const top = s.stack[0];
    const targeted = new Set((top?.targets ?? []).map((r) => r?.card).filter((x): x is number => x != null));
    // your band of cards playable from exile: the ones you can't use right now are greyed out
    const band = new Set((s.players.find((p) => p.id === this.localId)?.exilePlayable ?? []).filter((id) => s.cards[id]?.zone === 'Exile'));
    const must = new Set(this.isDeclaringAttack() ? this.prompt.mustAttack?.map((m) => m.card) : []);
    for (const [id, obj] of this.cards) {
      const c = obj.state;
      obj.setMustAttack(must.has(id) && !c.attacking);
      obj.setDim(band.has(id) && !actionable.has(id) && !selectable.has(id) && !chosen.has(id));
      let h: Highlight = 'none';
      // what a card is doing in combat outranks "you could click this"
      if (chosen.has(id) || this.group.has(id)) h = 'chosen';
      else if (selectable.has(id)) h = 'selectable';
      else if (c.attacking) h = 'attacking';
      else if (c.blocking) h = 'blocking';
      else if (targeted.has(id)) h = 'target';
      else if (autoPay.has(id)) h = 'autoPay';
      else if (actionable.has(id)) h = 'playable';
      obj.setHighlight(h);
    }
  }

  /** Each player's Speed card rings their current speed on its printed track. */
  private refreshSpeedMarks(state: GameState): void {
    for (const p of state.players) {
      for (const id of p.zones.Command) {
        const c = state.cards[id];
        // Forge's speed effect: its image key names the speed card ("t:speed|DFT|14", "t:max_speed|…")
        if (c?.effect && /^t:(max_)?speed\|/.test(c.imageKey ?? '')) this.cards.get(id)?.setSpeedMark(p.speed ?? null);
      }
    }
  }

  /**
   * Your commanders sitting in their slot (not flying to or from it) wear the aura; any others lose it. Only
   * commanders: other things in your command zone (speed's "Start Your Engines!", emblems) sit beside them plain.
   */
  private syncCommandAura(): void {
    const me = this.state?.players.find((p) => p.id === this.localId);
    const out: { id: number; root: THREE.Object3D; colors: string }[] = [];
    for (const id of me?.zones.Command ?? []) {
      const obj = this.cards.get(id);
      if (obj && obj.state.commander && !this.flying.has(id) && obj.state.zone === 'Command') out.push({ id, root: obj.root, colors: obj.state.colors ?? '' });
    }
    this.commandAura.sync(out);
  }

  /** The arrows on the table; one aimed at a player names them, so its end can follow their badge. */
  private arrowSpecs: { from: THREE.Vector3; to: THREE.Vector3; color: string; mark?: LinkMark; player?: number; fromItem?: number; toItem?: number }[] = [];
  /** the Stack item whose targets are shown: the one hovered in the panel, else the next to resolve */
  private stackFocus: number | null = null;

  /** Show the targets of this Stack item (hovered in the panel), or of the next to resolve again (null). */
  focusStack(itemId: number | null): void {
    if (this.stackFocus === itemId) return;
    this.stackFocus = itemId;
    this.refreshArrows();
  }

  /**
   * Badges are fixed on screen while the arrows live on the table, so when the camera moves (the Auto view
   * framing combat) or a badge slides, an arrow's end would drift off it onto the board until the next
   * update. Re-aim those ends every frame, rebuilding only when one has actually moved.
   */
  private followBadges(): void {
    let moved = false;
    for (const a of this.arrowSpecs) {
      // ends pinned to the screen: a player's badge, a Stack item's card in the panel
      const to = a.player != null ? this.playerArrowEnd(a.player) : a.toItem != null ? this.stackArrowEnd(a.toItem) : null;
      if (to && to.distanceToSquared(a.to) > 0.0025) {
        a.to = to;
        moved = true;
      }
      const from = a.fromItem != null ? this.stackArrowEnd(a.fromItem) : null;
      if (from && from.distanceToSquared(a.from) > 0.0025) {
        a.from = from;
        moved = true;
      }
    }
    if (moved) this.arrows.set(this.arrowSpecs);
  }

  /** The Stack panel was drawn again: tethers start at its cards, so they're worked out afresh. */
  refreshTethers(): void {
    this.refreshArrows();
  }

  private refreshArrows(): void {
    const s = this.state;
    if (!s) return;
    const arrows: typeof this.arrowSpecs = [];
    for (const a of s.combat ?? []) {
      const from = this.layoutWorld(a.attacker);
      if (!from) continue;
      const pid = a.defender?.player;
      const to = pid != null ? this.playerArrowEnd(pid) : a.defender?.card != null ? this.layoutWorld(a.defender.card) : null;
      if (to && a.blockers.length === 0) arrows.push({ from, to, color: '#ff5a2a', mark: 'fire', player: pid ?? undefined });
      for (const b of a.blockers) {
        const bw = this.layoutWorld(b);
        if (bw) arrows.push({ from: bw, to: from, color: '#7fc4ff' });
      }
    }
    // what a spell or ability on the Stack targets: the one hovered in the panel, else the next to resolve.
    // The tether starts under a spell's card in the stack's fan; an ability's, at its card in the Stack panel (or the
    // panel's tab), never at the permanent it came from. Until either shows the item there's no tether; the panel
    // asks for it once it's drawn
    const item = s.stack.find((x) => x.id === this.stackFocus) ?? s.stack[0];
    if (item) {
      const from = this.stackArrowEnd(item.id);
      // the design's target links: blue for a spell, violet for an ability or trigger
      const ability = !!item.ability || !!item.trigger;
      for (const t of item.targets) {
        // a spell or ability on the Stack (a counterspell's target) is pointed at in the panel
        const onStack = t?.stack != null ? s.stack.find((x) => x.id === t.stack && x.id !== item.id)
          : t?.card != null ? s.stack.find((x) => x.source === t.card && x.id !== item.id && !x.ability && !x.trigger) : undefined;
        if (t?.stack != null && !onStack) continue;
        const toItem = onStack ? onStack.id : undefined;
        const to = toItem != null ? this.stackArrowEnd(toItem) : t?.card != null ? this.layoutWorld(t.card) : t?.player != null ? this.playerArrowEnd(t.player) : null;
        if (from && to) {
          arrows.push({
            from, to,
            color: ability ? '#b07aff' : '#4ea8ff',
            mark: ability ? 'sigil-violet' : 'sigil-blue',
            player: t?.card == null ? t?.player ?? undefined : undefined,
            // pinned to its card in the panel, which can move (the panel rides up, a card lifts on hover)
            fromItem: item.id,
            toItem,
          });
        }
      }
    }
    this.arrowSpecs = arrows;
    this.arrows.set(arrows);
  }

  private layoutWorld(id: number): THREE.Vector3 | null {
    const p = this.layout.get(id);
    if (!p) return this.cardWorld(id);
    return new THREE.Vector3().setFromMatrixPosition(this.targetWorld(p));
  }

  /** Hit-test helpers for input. */
  /** Everything clickable except local hand cards, which are hit through their zones. */
  pickables(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const c of this.cards.values()) if (!this.handZones.has(c.id)) out.push(...c.meshes);
    if (!this.stackDocked) for (const a of this.abilityCards.values()) out.push(...a.meshes);
    return out;
  }

  /** Whether a card is your commander in its command-zone slot by the hand. */
  isLocalCommand(id: number): boolean {
    return !!this.state?.players.find((p) => p.id === this.localId)?.zones.Command.includes(id);
  }

  isLocalHand(id: number): boolean {
    const me = this.state?.players.find((p) => p.id === this.localId);
    return !!me?.zones.Hand.includes(id);
  }

  stackItemFor(cardId: number): number | null {
    const item = this.state?.stack.find((s) => s.source === cardId);
    return item ? item.id : null;
  }

  /** Whose side of the table a point on it belongs to. */
  playerAt(point: THREE.Vector3): number | null {
    return this.state ? seatAt(this.state, this.localId, point) : null;
  }

  targetablePlayers(): Set<number> {
    const out = new Set(this.selection.targets.map((t) => t?.player).filter((x): x is number => x != null));
    // declaring attackers: Forge attacks one defender at a time, and clicking a player switches to them
    if (this.isDeclaringAttack()) for (const p of this.state?.players ?? []) if (p.id !== this.localId && !p.lost) out.add(p.id);
    return out;
  }

  isDeclaringAttack(): boolean {
    return this.prompt.input === 'InputAttack';
  }

  isDeclaringBlock(): boolean {
    return this.prompt.input === 'InputBlock';
  }

  /** Replace (or with additive, extend) the box-selected group and show it. */
  setGroup(ids: number[], additive = false): void {
    if (!additive) this.group.clear();
    for (const id of ids) this.group.add(id);
    this.refreshHighlights();
  }

  clearGroup(): void {
    if (!this.group.size) return;
    this.group.clear();
    this.refreshHighlights();
  }

  /** Draw the drag arrows from a creature (or a selected group) to a point (snapped to the target when there is one), or clear them. */
  showAim(from: number | number[] | null, to: THREE.Vector3 | null, kind: 'attack' | 'block', targetCard: number | null): void {
    const ids = from == null ? [] : Array.isArray(from) ? from : [from];
    const color = kind === 'attack' ? '#ff5a2a' : '#7fc4ff';
    const starts = ids.map((id) => this.cardWorld(id)).filter((p): p is THREE.Vector3 => p != null);
    this.aimArrows.set(to ? starts.map((start) => ({ from: start, to, color })) : []);
    if (targetCard !== this.aimCard) {
      const was = this.aimCard;
      this.aimCard = targetCard;
      if (was != null) this.refreshHighlights();
      if (targetCard != null) this.cards.get(targetCard)?.setHighlight('target');
    }
  }

  /** Your creatures on the battlefield whose centres lie inside a screen rectangle (for a selection box). */
  creaturesInRect(rect: { left: number; top: number; right: number; bottom: number }): number[] {
    const me = this.state?.players.find((p) => p.id === this.localId);
    if (!me) return [];
    const out: number[] = [];
    for (const id of me.zones.Battlefield) {
      if (!this.state!.cards[id]?.creature) continue;
      const w = this.cardWorld(id);
      if (!w) continue;
      const p = this.toScreen(w);
      if (p.x >= rect.left && p.x <= rect.right && p.y >= rect.top && p.y <= rect.bottom) out.push(id);
    }
    return out;
  }

  /** The player your attackers are currently aimed at (Forge's current defender), while declaring. */
  currentDefender(): number | null {
    if (!this.isDeclaringAttack()) return null;
    return this.selection.chosen.find((r) => r?.player != null)?.player ?? null;
  }
}
