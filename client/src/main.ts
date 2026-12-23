import './phone';
import { holdForWarmUp, startWarmUp, warmUpStatus } from './cards/warmup';
import { BLING_OWNER } from './rebuilt/common.js';
import { setSnapshotRenderer } from './rebuilt/snapshot';
import { keepDeckImages } from './scene/textures';
import { fullControl, onStops, setFullControl, setStop, stopsNow } from './stops';
import './style.css';
import './theme.css';
// the interface size: applied before anything is laid out, so the page doesn't open small and then jump
import './uiScale';
import * as THREE from 'three';
import gsap from 'gsap';
import { Bridge } from './net';
import type { CardState, GameState, RequestMsg, ServerMsg, UpdateMsg } from './protocol';
import { exileStripAnchor, fitHand, HAND, hitCounterRow, hitCounters, stackKey } from './scene/layout';
import { CARD_H } from './scene/cardMesh';
import { Stage } from './scene/stage';
import { Table } from './game/table';
import { Input, type AimTarget } from './game/input';
import { CameraDirector } from './game/camera';
import { CONVOKE_INPUT, Hud } from './ui/hud';
import { TableTalk } from './ui/talk';
import { stepAmbient } from './ui/ambient';
import { manaWheel } from './ui/manaWheel';
import { countPicker } from './ui/countPicker';
import { sfx } from './audio';
import { closeTour, maybeFirstGameTour } from './ui/tour';
import { settings, onSettings } from './settings';
import { claudeKey, DeckSetup, type GameSetup } from './ui/decks';
import { askName, joinScreen, LobbyView, onlineChooser } from './ui/lobby';

const stage = new Stage(document.getElementById('stage') as HTMLCanvasElement);
// the previews of your 3D cards (the zoom, the stack) are stills drawn by the table's renderer
setSnapshotRenderer(stage.renderer);
// card art kept on this machine, so cards seen before still show when Scryfall is down (public/card-cache-sw.js),
// and kept for good rather than cleared when the disk runs short
if ('serviceWorker' in navigator) void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}card-cache-sw.js`).catch(() => {});
void navigator.storage?.persist?.().catch(() => false);
const table = new Table(stage);
const hud = new Hud();
// arrows aimed at a player end on their badge, wherever the HUD has put it
table.badgeAt = (id) => hud.badgeCenter(id);
// and a player who's hit bleeds out from behind all of it
table.plateRect = (id) => hud.plateRect(id);
// the stack's fan sits between the badges at the top right and the prompt below
table.stackTop = (leftPx, height, usual) => hud.stackTop(leftPx, height, usual);
hud.onPromptSize = () => table.replaceStack();
// tethers from a spell or ability on the Stack start at its card in the panel; hovering one shows its targets
table.stackAt = (itemId) => hud.stackAnchor(itemId);
table.poolAt = (pid, color) => hud.poolPip(pid, color);
table.onManaPooled = (pid, color) => hud.poolGlow(pid, color);
hud.onStackHover = (itemId) => table.focusStack(itemId);
hud.onStackDrawn = () => table.refreshTethers();
hud.onStackList = (open) => table.setStackListOpen(open);
const director = new CameraDirector(stage);
table.onOpponentCast = (card, who) => hud.revealCast(card, `${who} casts ${card.name}`, 2200);
table.onPlayerHit = (pid, amount) => hud.hitPlate(pid, amount);
// ?bridge=7778 points the client at another bridge instance (used for automated testing)
const bridgePort = new URLSearchParams(location.search).get('bridge') ?? '7777';
/**
 * Served by the relay (a friend opened an invite): there's no rules engine on this computer, so the page joins
 * the host's game through the relay. Anywhere else (the dev server, the bridge's own server) it's the full app.
 */
const onRelay = new URLSearchParams(location.search).has("relay") || !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname);
const relaySocket = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
const bridge = new Bridge(`ws://127.0.0.1:${bridgePort}`);
/** the relay's web address (from the bridge's welcome), for "Join a friend's game" */
let relayHttp: string | null = onRelay ? `${location.protocol}//${location.host}` : null;

let lastSetup: GameSetup = { format: 'constructed', players: 2, decks: [], names: [] };
let gameOverShown = false;

/** seconds each phase stays lit before the next is shown (shorter while catching up) */
const PHASE_DWELL = 0.32;

// Every server message runs in arrival order; updates await their animations so the
// player always sees what the AI did before being asked to respond.
const queue: ServerMsg[] = [];
let draining = false;
/** a loop is being repeated for you (LoopWatch): its updates are shown folded together, not round by round */
let loopRunning = false;

/** queued updates (back to back, no decision between) at which the client stops animating each one */
const CATCHUP_AT = 24;
/** the newest updates still played out when catching up */
const KEEP_ANIMATED = 6;
/** seconds the outcome of combat damage holds on screen */
const COMBAT_RESULT_HOLD = 1.0;

/** when each stack item first showed (performance.now()), for the Stack pace setting */
const stackShownAt = new Map<number, number>();

/**
 * Stack pace: an update that resolves something off the stack waits until that item has been on screen for the
 * chosen time. The engine has already moved on; only the table's showing of it waits (as it does for any
 * animation), and time the player spent holding priority over the item counts toward it. It isn't shortened
 * when the table hurries to catch up: the player asked for the time.
 */
async function holdStack(msg: UpdateMsg): Promise<void> {
  const hold = Number(settings.stackHold);
  if (!(hold > 0) || !table.state) return;
  const still = new Set(msg.state.stack.map((x) => x.id));
  const now = performance.now();
  let wait = 0;
  for (const item of table.state.stack) {
    const at = stackShownAt.get(item.id);
    if (!still.has(item.id) && at != null) wait = Math.max(wait, at + hold * 1000 - now);
  }
  if (wait > 10) await new Promise((r) => setTimeout(r, wait));
}

/** Notes the stack items an update shows (from when they appeared on screen), forgetting resolved ones. */
function noteStack(msg: UpdateMsg, shown: number): void {
  const ids = new Set(msg.state.stack.map((x) => x.id));
  for (const id of ids) if (!stackShownAt.has(id)) stackShownAt.set(id, shown);
  for (const id of stackShownAt.keys()) if (!ids.has(id)) stackShownAt.delete(id);
}

/**
 * events the player should see happen: updates carrying them are never folded into a catch-up (which keeps only the
 * newest update's events). A counter is one: its update otherwise looks routine (a card off the stack into a
 * graveyard), so with the table catching up after a run of AI turns the palm was dropped.
 */
const SHOWN_EVENTS = new Set(['PlayerDamaged', 'CardDamaged', 'PlayerLivesChanged', 'SpellAbilityCast', 'TurnBegan', 'SpellCountered']);

/** Whether an update shows something happening, rather than routine bookkeeping. */
function worthSeeing(m: UpdateMsg): boolean {
  for (const e of m.events) {
    if (SHOWN_EVENTS.has(e.event)) return true;
    if (e.event === 'CardChangeZone') {
      const from = (e.from as { zone?: string } | null)?.zone;
      const to = (e.to as { zone?: string } | null)?.zone;
      if (from === 'Battlefield' || to === 'Battlefield' || to === 'Stack') return true;
    }
  }
  // attackers or blockers being declared show up as cards newly attacking or blocking
  for (const c of Object.values(m.state.cards)) {
    const was = table.state?.cards[c.id];
    if ((c.attacking && !was?.attacking) || (c.blocking && !was?.blocking)) return true;
  }
  return false;
}

/**
 * Several updates as one: card changes merged in order (each update carries only what changed), everything
 * else from the newest. Only the newest one's events are kept, plus the last turn start so the camera
 * still knows whose turn it is, and every mana pool event saying where mana went.
 */
function mergeUpdates(msgs: UpdateMsg[]): UpdateMsg {
  const last = msgs[msgs.length - 1];
  const cards: UpdateMsg['state']['cards'] = {};
  for (const m of msgs) Object.assign(cards, m.state.cards);
  // mana moving too (the motes from each source to the pool, and on into what it paid for): dropping a pool event
  // lost the mote from the land, and the mana then came out of the pool alone, from over your hand
  const mana = msgs.slice(0, -1).flatMap((m) => m.events).filter((e) => e.event === 'ManaPool' && e.flow);
  const events = [...mana, ...last.events];
  const turnBegan = msgs.flatMap((m) => m.events).filter((e) => e.event === 'TurnBegan').pop();
  if (turnBegan && !events.includes(turnBegan)) events.unshift(turnBegan);
  return { ...last, events, state: { ...last.state, cards } };
}

/** Each run of updates waiting in the queue as one (a loop that just ended: its rounds aren't played out one by one). */
function foldQueuedUpdates(): void {
  for (let i = 0; i < queue.length; i++) {
    if (queue[i].type !== 'update') continue;
    let j = i;
    while (j + 1 < queue.length && queue[j + 1].type === 'update') j++;
    if (j > i) queue.splice(i, j - i + 1, mergeUpdates(queue.slice(i, j + 1) as UpdateMsg[]));
  }
}

/** How a loop being repeated for you is going: the bar with its rounds and a Stop, then what it did. */
function loopStatus(msg: Extract<ServerMsg, { type: 'loop' }>): void {
  if (!inGame) return;
  if (msg.state === 'running') {
    loopRunning = true;
    hud.showLoop(msg.label, msg.rounds, () => bridge.loopStop());
    return;
  }
  loopRunning = false;
  foldQueuedUpdates();
  hud.hideLoop();
  if (msg.summary) hud.toast(msg.summary, 'message', 8000);
}

async function drain(): Promise<void> {
  if (draining) return;
  draining = true;
  while (queue.length) {
    let msg = queue.shift()!;
    // a loop repeating: everything that has arrived is shown at once, so the table keeps up with it
    if (loopRunning && msg.type === 'update') {
      let run = 0;
      while (run < queue.length && queue[run].type === 'update') run++;
      if (run > 0) msg = mergeUpdates([msg, ...(queue.splice(0, run) as UpdateMsg[])]);
    }
    // far behind (a big board's turns produce updates faster than they can be shown): jump ahead to the
    // newest few, applying everything in between at once, instead of falling further behind all game
    // Only routine updates are folded (phase steps, priority passes, bookkeeping); anything worth seeing
    // (combat, damage, life, casts, creatures arriving or dying) always plays out.
    if (msg.type === 'update' && !worthSeeing(msg)) {
      let run = 0;
      while (run < queue.length && queue[run].type === 'update') run++;
      if (run >= CATCHUP_AT) {
        let quiet = 0;
        while (quiet < run - KEEP_ANIMATED && !worthSeeing(queue[quiet] as UpdateMsg)) quiet++;
        if (quiet > 0) msg = mergeUpdates([msg, ...(queue.splice(0, quiet) as UpdateMsg[])]);
      }
    }
    const backlog = queue.filter((m) => m.type === 'update').length;
    // play at normal speed unless well behind, never rush past what is happening, and combat damage always
    // at full length: it's what the player most needs to take in
    const combatHit = msg.type === 'update' && msg.events.some((e) => table.isCombatDamage(e));
    table.timeScale = (combatHit ? 1 : Math.min(1.75, 1 + Math.max(0, backlog - 8) / 30)) * (import.meta.env.DEV ? ((window as unknown as { __slow?: number }).__slow ?? 1) : 1);
    if (msg.type === 'update') await holdStack(msg);
    const phaseBefore = table.state ? `${table.state.turn}|${table.state.phase}` : '';
    const started = performance.now();
    try {
      await handle(msg);
    } catch (err) {
      console.error('failed handling', msg, err);
    }
    // (The Stack panel shows an update's items once its animations are done: the time starts there)
    if (msg.type === 'update') noteStack(msg, performance.now());
    // every step of the turn gets a beat on screen, even when nothing happens in it (end of combat, end
    // step, the next player's untap and upkeep), so the turn visibly passes instead of jumping
    // the result of combat damage stays up for a moment (life totals, deaths) before the game moves on
    if (combatHit) await new Promise((r) => setTimeout(r, COMBAT_RESULT_HOLD * 1000));
    if (msg.type === 'update' && table.state && `${table.state.turn}|${table.state.phase}` !== phaseBefore) {
      const dwell = PHASE_DWELL / table.timeScale - (performance.now() - started) / 1000;
      if (dwell > 0.01) await new Promise((r) => setTimeout(r, dwell * 1000));
    }
  }
  draining = false;
  refreshPrompt();
}

function refreshPrompt(): void {
  if (!table.state) return;
  hud.setPrompt(table.prompt, table.selection, draining && queue.length > 0, table.state, table.localId);
  // clicks from here on answer this prompt
  bridge.shownInput = table.prompt.inputId;
  askLifeIfNoMana();
  driveResolveAll();
  hud.setPhase(table.state, table.localId);
  hud.setStack(table.state, table.localId);
  refreshBrowser();
}

/**
 * "OK to all": keeps passing priority until the stack that was there when it was pressed has resolved.
 * Your own triggers that join along the way resolve too; anything an opponent adds stops it, so you can
 * answer. A choice a resolving spell asks for (a target, a mode) is left to you, and it carries on after.
 */
let resolving: { known: Set<number>; sent: number | undefined } | null = null;

function startResolveAll(): void {
  const s = table.state;
  if (resolving) {
    resolving = null;
  } else if (s && s.stack.length) {
    resolving = { known: new Set(s.stack.map((it) => it.id)), sent: undefined };
  }
  refreshPrompt();
}

function driveResolveAll(): void {
  const s = table.state!;
  const p = table.prompt;
  const busy = draining && queue.length > 0;
  if (resolving) {
    if (s.stack.length === 0 || s.gameOver) {
      resolving = null;
    } else {
      const added = s.stack.find((it) => !resolving!.known.has(it.id) && it.controller != null && it.controller !== table.localId);
      if (added) {
        resolving = null;
        const who = s.players.find((pl) => pl.id === added.controller)?.name ?? 'An opponent';
        hud.toast(`Stopped: ${who} added something to the stack`);
      } else {
        s.stack.forEach((it) => resolving!.known.add(it.id));
        if (p.input === 'InputPassPriority' && p.ok?.enabled && !busy && p.inputId !== resolving.sent) {
          resolving.sent = p.inputId;
          bridge.act({ action: 'ok' }, p.inputId);
        }
      }
    }
  }
  const offer = !resolving && p.input === 'InputPassPriority' && !!p.ok?.enabled && s.stack.length >= 2;
  hud.setResolveAll(resolving ? 'running' : offer ? 'offer' : 'hidden', s.stack.length);
}

/**
 * Paying a cost whose only unpaid symbols life can pay (Phyrexian mana, K'rrik's {B}), and Forge's Auto
 * can't pay them with mana: there's no mana left that could, so ask whether to pay it all with life.
 * Checked again after a beat, so a passing in-between update (buttons reset mid-refresh) doesn't ask.
 */
let lifeAsked = '';
let lifeTimer = 0;
function askLifeIfNoMana(): void {
  const p = table.prompt;
  const lp = p.lifePay;
  if (!lp) hud.dismissLifePayment();
  const due = () => {
    const q = table.prompt;
    const l = q.lifePay;
    if (!l || !l.onlyLife || q.ok?.enabled || (draining && queue.length > 0)) return null;
    const total = l.shards * l.each;
    if (l.life - l.committed < total) return null;
    return { key: `${q.inputId}|${l.shards}`, total, l, inputId: q.inputId };
  };
  const first = due();
  if (!first || first.key === lifeAsked) return;
  clearTimeout(lifeTimer);
  lifeTimer = window.setTimeout(() => {
    const now = due();
    if (!now || now.key !== first.key || now.key === lifeAsked) return;
    lifeAsked = now.key;
    hud.confirmLifePayment(now.total, now.l.life - now.l.committed, () => {
      for (let i = 0; i < now.l.shards; i++) bridge.act({ action: 'player', id: now.l.player }, now.inputId);
    });
  }, 300);
}

/**
 * Selectable cards that aren't on the table (library search etc.) get the browser overlay, and so do selectable
 * graveyard cards: the graveyard is a pile showing only its top card (Baron Helmut Zemo's boast picks several).
 */
/** Above this many cards in hand, discarding down to hand size is done in the card browser, not the crowded fan. */
const BIG_HAND = 12;

function refreshBrowser(): void {
  const s = table.state!;
  let p = table.prompt;
  // discarding down to your maximum hand size (Forge: "Cleanup Phase / Select 3 card(s) to discard to bring your
  // hand down to the maximum of 7 cards.") from a hand too big to pick from comfortably: in the card browser
  const hand = s.players.find((pl) => pl.id === table.localId)?.zones.Hand ?? [];
  const cleanup = p.input === 'InputSelectCardsFromList' ? /^Cleanup Phase\s+Select (\d+) card\(s\) to discard to bring your hand down to the maximum of (\d+)/.exec(p.message ?? '') : null;
  const bigDiscard = !!cleanup && hand.length > BIG_HAND;
  if (cleanup && bigDiscard) {
    const n = Number(cleanup[1]);
    p = { ...p, message: `Discard ${n} card${n === 1 ? '' : 's'}: your hand can hold at most ${cleanup[2]}` };
  }
  const offTable = table.selection.cards.filter((id) => s.cards[id] && ((bigDiscard && hand.includes(id)) || !table.cards.has(id) || s.cards[id].zone === 'Graveyard'));
  const chosen = new Set(table.selection.chosen.map((r) => r?.card).filter((x): x is number => x != null));
  const cards = offTable.map((id) => s.cards[id]);
  // (the prompt's card, or the spell being cast, which is on its way to the stack)
  const name = /^(.+?)(?: \(\d+\))?(?: - |\n)/.exec(p.message ?? '')?.[1];
  const source = (p.card != null ? s.cards[p.card] : undefined) ?? Object.values(s.cards).find((c) => c.visible && c.name === name && c.zone !== 'Library') ?? null;
  hud.setBrowser(cards.length ? { cards, chosen, max: table.selection.max, prompt: p, state: s, localId: table.localId, source } : null, (id) => {
    const c = s.cards[id];
    // one from each player: picking another of theirs takes the first one back
    if (p.onePer === 'player' && !chosen.has(id)) {
      const had = cards.find((x) => chosen.has(x.id) && x.owner === c.owner);
      if (had) bridge.act({ action: 'card', id: had.id });
    }
    bridge.act({ action: 'card', id });
  });
}

/** the loading screen's words while a game is set up, and how to stop holding it for the art */
let shuffling = 'Shuffling up…';
let skipHold: (() => void) | null = null;

async function handle(msg: ServerMsg): Promise<void> {
  switch (msg.type) {
    case 'talk':
      talk.add(msg);
      break;
    case 'starting':
      stage.setAttract(false);
      hud.loading(`Shuffling up…\n${msg.decks.join('  vs  ')}`);
      // the rebuilt cards' art: prepared from now, while Forge sets the table
      // the art's depth and clean plates, for Card Bling's 3D cards (printed cards need none of it)
      startWarmUp(settings.cardStyle === '3d' ? msg.art?.filter((d) => d.own) : undefined);
      // every card in the decks kept on this machine ahead of play (in the background), so they show without Scryfall
      keepDeckImages((msg.art ?? []).flatMap((d) => d.cards));
      shuffling = `Shuffling up…\n${msg.decks.join('  vs  ')}`;
      break;
    case 'gameStarted':
      // the loading screen holds while the art is prepared (everything after this waits in the queue behind it);
      // kept from earlier games, it's a moment at most
      const holdFrom = performance.now();
      await holdForWarmUp(
        (st) => hud.loadingProgress(shuffling, st.total ? `${st.stage} · ${st.done} of ${st.total}` : st.stage, st.total ? st.done / st.total : 0, () => skipHold?.()),
        (fn) => (skipHold = fn),
      );
      skipHold = null;
      if (import.meta.env.DEV) (window as unknown as { __lastHold: unknown }).__lastHold = { ms: Math.round(performance.now() - holdFrom), status: warmUpStatus() };
      stage.setAttract(false);
      inGame = true;
      restarting = false;
      resolving = null;
      // the game HUD (phase tracker, buttons, stack) only shows during a game
      document.body.classList.add('in-game');
      table.reset();
      director.reset();
      hud.setStack(null, -1);
      hud.resetPlayers();
      table.localId = msg.you[0];
      // Card Bling dresses this player's own cards
      BLING_OWNER.id = msg.you[0];
      gameOverShown = false;
      setFullControl('off');
      sendOptions();
      hud.closeOverlay();
      sfx.startMusic();
      maybeFirstGameTour(document.getElementById('hud')!, () => (table.state?.players.find((p) => p.id === table.localId)?.zones.Hand.length ?? 0) > 0);
      break;
    case 'update':
      if (!inGame) break;
      await applyUpdate(msg);
      break;
    case 'request':
      if (!inGame) break;
      await answer(msg);
      break;
    case 'stopUsed':
      if (stopsNow()[msg.key] === 'once') setStop(msg.key, null);
      break;
    case 'vote':
      hud.showVote(msg);
      break;
    case 'welcome':
      if (msg.relay !== undefined) relayHttp = msg.relay ?? null;
      break;
    case 'lobby':
      // drawn now unless a game is on screen (then when the player leaves it), or one is being restarted
      if (!inGame && !restarting) {
        hud.closeOverlay();
        document.querySelectorAll('.modal:not(.deck-modal)').forEach((m) => m.remove());
      }
      lobby.update(msg, !inGame && !restarting);
      break;
    case 'lobbyClosed':
      lobby.clear();
      if (inGame) leaveTable();
      if (onRelay) showJoin(msg.reason);
      else {
        hud.toast(msg.reason, 'error');
        showMenu();
      }
      break;
    case 'notice':
      if (msg.kind === 'message' || msg.kind === 'error') hud.toast(msg.text ?? '', msg.kind);
      // a restart: the table clears and the same match deals again (gameStarted follows). The old game's
      // backlog was dropped when the notice arrived; everything queued behind it is the new game's, so it stays
      if (msg.kind === 'restarting') {
        restarting = true;
        hud.closeVote();
        leaveTable(true);
        hud.loading(msg.text ?? 'Restarting the match…');
      }
      // the host ended an online game: back to the lobby
      if (msg.kind === 'gameAbandoned') {
        hud.toast(msg.text ?? 'The game was ended.', 'message');
        leaveTable();
        backToLobbyOrMenu();
      }
      // a click landed after the game had moved on from what was on screen: it was dropped, not misapplied
      if (msg.kind === 'stale' && performance.now() - lastStaleToast > 4000) {
        lastStaleToast = performance.now();
        hud.toast('The table was still catching up, so that click was skipped. Try again.');
      }
      if (msg.kind === 'gameFinished') showGameOver();
      break;
  }
}

/**
 * Arena-style payment: right after the player casts a spell or activates an ability themselves, Forge's
 * mana prompt is answered with "Auto" (it spends floating mana first, then taps sources). Payment prompts
 * the player didn't start — "counter unless you pay" and the like — are left for them to decide.
 */
/** when the "click was skipped" toast last showed, so a burst of clicks gets one */
let lastStaleToast = 0;
let autoPayUntil = 0;
/** set once the cast has moved past plain priority (targets, payment…), so a later priority prompt means it's over */
let autoPayMovedOn = false;
/**
 * The newest prompt the bridge has sent. The table shows updates one at a time, a beat behind (animations, the
 * Stack's pace), so what's on screen can be the payment the last spell already finished; a click is judged by this.
 */
let latestPrompt: UpdateMsg['prompt'] | null = null;
/** the newest prompt's number when auto-pay was armed: prompts numbered below it were before the click (still queued to show) */
let autoPayAfter = 0;

/** movedOn: the cast is already past plain priority (a button on its convoke prompt), so a priority prompt ends it */
function armAutoPay(movedOn = false): void {
  autoPayUntil = performance.now() + 30000;
  autoPayMovedOn = movedOn;
  autoPayAfter = latestPrompt?.inputId ?? 0;
}

/** Whether Forge is asking for a payment right now (by the newest prompt, not the one still on screen). */
function payingNow(): boolean {
  return !!(latestPrompt ?? table.prompt).input?.startsWith('InputPayMana');
}

function maybeAutoPay(msg: UpdateMsg): void {
  const p = msg.prompt;
  if (performance.now() > autoPayUntil || !p.ok?.enabled) return;
  // a prompt from before the click, still being played through: the last spell's payment (already made) or the
  // priority after it. Answering it would spend auto-pay on a prompt that's gone and leave the new one to the player
  if (p.inputId != null && p.inputId < autoPayAfter) return;
  if (p.input === 'InputPassPriority') {
    // a priority prompt right after the click is stale; one after targeting/payment means the cast ended
    if (autoPayMovedOn) autoPayUntil = 0;
    return;
  }
  autoPayMovedOn = true;
  if (p.input?.startsWith('InputPayMana')) {
    // the payment's own buttons (Forge's Auto), not ones left from the prompt before it, which come without
    // the life payment and would have Phyrexian mana tapped for without asking
    if (p.ok.label !== 'Auto') return;
    autoPayUntil = 0;
    // Phyrexian mana: mana or life is the player's choice (Auto, or the Pay 2 life button)
    if (p.lifePay) return;
    // answers this payment prompt specifically, not whatever is on screen (or whatever Forge shows by the time
    // it lands). Flagged as automatic: if Forge's plan would sacrifice a source (Lotus Petal, a Treasure), the
    // bridge leaves the prompt up and says so, and the player taps their mana or presses Auto themselves.
    bridge.act({ action: 'ok', auto: true }, p.inputId);
  }
}

/**
 * Combat explanations. Forge skips the blockers step when you have nothing that can block, and a creature
 * with haste attacks the turn it arrives; both are easy to miss, so say so.
 */
const combatNotes = { turn: -1, blockPrompt: false, blockNote: false, arrived: new Set<number>(), hasteNoted: new Set<number>() };

function explainCombat(msg: UpdateMsg): void {
  const s = table.state;
  if (!s) return;
  if (s.turn !== combatNotes.turn) {
    Object.assign(combatNotes, { turn: s.turn, blockPrompt: false, blockNote: false });
    combatNotes.arrived.clear();
    combatNotes.hasteNoted.clear();
  }
  for (const e of msg.events) {
    const to = (e.to as { zone?: string } | null)?.zone;
    const card = (e.card as { card?: number } | null)?.card;
    if (e.event === 'CardChangeZone' && to === 'Battlefield' && card != null) combatNotes.arrived.add(card);
  }
  if (msg.prompt.input === 'InputBlock') combatNotes.blockPrompt = true;
  const attacks = s.combat ?? [];
  // haste: an opponent's creature attacking the turn it came in
  for (const a of attacks) {
    const c = s.cards[a.attacker];
    if (!c || c.controller === table.localId || combatNotes.hasteNoted.has(a.attacker)) continue;
    if (combatNotes.arrived.has(a.attacker) && c.keywords?.includes('Haste')) {
      combatNotes.hasteNoted.add(a.attacker);
      hud.toast(`${c.name} has haste — it can attack the turn it arrives`, 'message');
    }
  }
  // blocks skipped: you were attacked, combat is past declaring blockers, and you were never asked
  const late = s.phase === 'COMBAT_FIRST_STRIKE_DAMAGE' || s.phase === 'COMBAT_DAMAGE' || s.phase === 'COMBAT_END';
  const atMe = attacks.filter((a) => a.defender?.player === table.localId);
  if (late && atMe.length && !combatNotes.blockPrompt && !combatNotes.blockNote) {
    combatNotes.blockNote = true;
    const me = s.players.find((p) => p.id === table.localId);
    const mine = (me?.zones.Battlefield ?? []).map((id) => s.cards[id]).filter((c) => c?.creature);
    const reasons = mine.flatMap((c) => (c!.cantBlock ? [`${c!.name} can't block`] : c!.tapped ? [`${c!.name} is tapped`] : []));
    const why = mine.length === 0 ? 'you have no creatures' : reasons.length ? reasons.join(', ') : 'none of your creatures can block these attackers';
    hud.toast(`No blocks possible: ${why}`, 'message');
  }
}

/** An opponent's scry or surveil: how many stayed on top. */
function tellLooks(msg: UpdateMsg): void {
  for (const e of msg.events) {
    if (e.event !== 'Scry' && e.event !== 'Surveil') continue;
    const id = (e.player as { player?: number } | null)?.player;
    const who = table.state?.players.find((p) => p.id === id);
    if (!who || id === table.localId) continue;
    const top = Number((e.event === 'Scry' ? e.toTop : e.toLibrary) ?? 0);
    const away = Number((e.event === 'Scry' ? e.toBottom : e.toGraveyard) ?? 0);
    hud.toast(`${who.name} ${e.event === 'Scry' ? 'scries' : 'surveils'}: ${top} on top, ${away} ${e.event === 'Scry' ? 'on the bottom' : 'to the graveyard'}`, 'message');
  }
}

async function applyUpdate(msg: UpdateMsg): Promise<void> {
  if (msg.prompt.input !== 'InputAttack') attackGroup = [];
  // a box-selected group lasts only while declaring (the table's refresh below redraws without it)
  if (msg.prompt.input !== 'InputAttack' && msg.prompt.input !== 'InputBlock') table.group.clear();
  maybeAutoPay(msg);
  const animating = table.apply(msg);
  // the camera turns toward what's about to happen while it animates
  director.update(table.state!, table.localId, msg.events, msg.selection, table.targetablePlayers());
  explainCombat(msg);
  tellLooks(msg);
  // full control for the turn lapses when the turn does
  if (fullControl() === 'turn' && msg.events.some((e) => e.event === 'TurnBegan')) setFullControl('off');
  await animating;
  refreshPrompt();
  if (msg.state.gameOver) showGameOver();
}

async function answer(req: RequestMsg): Promise<void> {
  // which mana a source makes: the wheel at the source, not a dialog
  if (req.kind === 'mana') {
    const world = req.card != null ? table.cardWorld(req.card) : null;
    const value = await manaWheel(req.options ?? [], { cancellable: !!req.cancellable, title: req.message ?? 'Choose the mana to add', near: world ? table.toScreen(world) : null });
    bridge.respond(req.id, value);
    return;
  }
  if (req.kind !== 'reveal' || req.options?.length) sfx.chime();
  const value = await hud.request(req, table.state, table.localId);
  bridge.respond(req.id, value);
}

function showGameOver(): void {
  const s = table.state;
  if (!s || gameOverShown || !s.gameOver) return;
  gameOverShown = true;
  const me = s.players.find((p) => p.id === table.localId);
  const won = !!me && s.winner === me.name;
  // the loser's mat collapses first (a few seconds), however the game's end reached us
  void table.settled().then(() => {
    // the end-of-game theme comes in with the screen (if it can't play, e.g. muted, the synthesized sting is tried)
    setTimeout(() => {
      if (sfx.playEnding()) return;
      if (won) sfx.victory();
      else sfx.defeat();
    }, 700);
    setTimeout(() => hud.gameOver(won, s.winner, () => startGame(lastSetup)), 900);
  });
}

/** shown when a game is asked for before the engine has loaded (it starts by itself once it has) */
const ENGINE_LOADING = 'Loading the card database. Your game starts by itself when it’s ready…';

function startGame(setup: GameSetup): void {
  lastSetup = setup;
  hud.loading(bridge.connected ? 'Starting game…' : ENGINE_LOADING);
  // the API key goes along only when an opponent has a gameplan (one the setup screen didn't get to translate)
  const planned = setup.decks.some((d, i) => i > 0 && d?.gameplan);
  bridge.start(setup.format, setup.players, undefined, setup.decks, setup.names, planned || setup.talk ? claudeKey() || undefined : undefined, !!setup.talk, setup.skill);
}

const deckSetup = new DeckSetup(document.getElementById('hud')!, bridge);

/** Whether a game is on: once you've left one, its last updates are ignored until the next game starts. */
let inGame = false;
/** a restart is under way: the old game is cleared, the new one not dealt yet (the lobby stays out of sight) */
let restarting = false;

/** Leave the game: stop it on the bridge, clear the table, and go back to the main menu. */
function exitToMenu(): void {
  bridge.endGame();
  leaveTable();
  backToLobbyOrMenu();
}

/** Clear the table and the game HUD (the game is over, abandoned, or left). */
/** keepQueue: what's queued is the next game's (a restart), so it stays */
function leaveTable(keepQueue = false): void {
  talk.clear();
  inGame = false;
  loopRunning = false;
  hud.hideLoop();
  document.body.classList.remove('in-game');
  sfx.stopMusic();
  hud.closeVote();
  closeTour();
  if (!keepQueue) queue.length = 0;
  table.reset();
  director.reset();
  hud.resetPlayers();
  hud.setStack(null, -1);
  hud.closeOverlay();
  document.querySelectorAll('.modal').forEach((m) => m.remove());
}

/** After a game: an online table goes back to its lobby; otherwise the main menu. */
function backToLobbyOrMenu(): void {
  if (lobby.current) lobby.show();
  else showMenu();
}

function showMenu(): void {
  if (onRelay) return showJoin(null);
  // the chosen battlefield drifts slowly behind the menus (and the setup screen, where it can be changed)
  stage.setAttract(true);
  hud.menu(
    async (format, players, title) => {
      const setup = await deckSetup.open(format, players, title);
      if (setup) startGame(setup);
      else showMenu();
    },
    () => onlineChooser(document.getElementById('hud')!, relayHttp, (format, players) => void hostOnline(format, players)),
  );
}

/** Host an online game: your name, then the bridge opens a lobby on the relay and the code comes back. */
async function hostOnline(format: 'constructed' | 'commander', players: number): Promise<void> {
  const name = await askName(document.getElementById('hud')!, 'Your name at the table', 'Open lobby');
  if (!name) return;
  hud.closeOverlay();
  hud.loading('Opening the lobby…');
  bridge.hostLobby(format, players, name);
}

/** The relay's page: join a friend's game by code (?join=CODE fills it in). */
function showJoin(message: string | null): void {
  const prefill = new URLSearchParams(location.search).get('join') ?? '';
  joinScreen(document.getElementById('hud')!, prefill, message, (code) => {
    hud.loading('Joining…');
    bridge.setUrl(`${relaySocket}/join/${code}`);
  });
}

const lobby = new LobbyView(document.getElementById('hud')!, bridge, deckSetup, (text, kind) => hud.toast(text, kind));
lobby.onLeave = () => {
  if (onRelay) showJoin(null);
  else showMenu();
};
// a friend's game that's gone for good (no such code, the host left): back to the join screen
bridge.onClosed((reason) => {
  lobby.clear();
  if (inGame) leaveTable();
  showJoin(reason);
});

bridge.onMessage((msg) => {
  if (msg.type === 'pong') return;
  if (msg.type === 'loop') return loopStatus(msg);
  // conversation doesn't wait behind the table's animations (a remark on the game does, so it can't give away
  // what hasn't been shown yet)
  if (msg.type === 'starting') talk.clear();
  if (msg.type === 'talkState') return talk.start(msg.lines, msg.deals);
  if (msg.type === 'deals') return talk.deals(msg.deals);
  if (msg.type === 'autoDecisions') return hud.setAutoDecisions(msg);
  if (msg.type === 'offer') return talk.settle(msg.id, msg.state);
  if (msg.type === 'talk' && (msg.human || msg.reply)) return talk.add(msg);
  // a restart: what's still queued from the old game (often seconds of an AI's turn) is dropped now, so the
  // notice is handled next and the new game, queued behind it, isn't cleared away with the old one
  if (msg.type === 'notice' && msg.kind === 'restarting') queue.length = 0;
  if (msg.type === 'update') latestPrompt = msg.prompt;
  queue.push(msg);
  void drain();
});
bridge.onStatus((connected) => {
  hud.setConnection(connected);
  if (!connected) return;
  sendOptions();
  const line = document.querySelector('.overlay.loading p');
  if (line?.textContent === ENGINE_LOADING) line.textContent = 'Starting game…';
});

/**
 * Declaring attackers in multiplayer: Forge sends clicked creatures at its "current defender" (the first
 * opponent until you pick another). Picking an opponent also re-aims the creatures you clicked since your
 * last pick, so "creatures, then opponent" works as well as "opponent, then creatures".
 */
let attackGroup: number[] = [];

function trackAttacker(id: number): void {
  if (!table.isDeclaringAttack()) return;
  const c = table.state?.cards[id];
  if (!c || c.controller !== table.localId || c.zone !== 'Battlefield') return;
  // clicking an attacker that's already aimed where you're pointing takes it back out
  const i = attackGroup.indexOf(id);
  if (i >= 0) attackGroup.splice(i, 1);
  else attackGroup.push(id);
}

/** Pick a player (or a planeswalker/battle card) to attack, taking the pending group along. */
function chooseDefender(pick: () => void): void {
  pick();
  if (table.isDeclaringAttack()) {
    for (const id of attackGroup) if (table.state?.cards[id]?.attacking) bridge.act({ action: 'card', id });
  }
  attackGroup = [];
}

function pickPlayer(id: number): void {
  if (table.isDeclaringAttack()) chooseDefender(() => bridge.act({ action: 'player', id }));
  else sureOfTarget({ player: id }, () => bridge.act({ action: 'player', id }));
}

/**
 * Whether one of your creatures can be dragged into combat right now, and how. strict (for a selection box):
 * also leave out creatures that plainly can't, so a sweep across the board picks only the ones that will go.
 */
function declarable(id: number, strict: boolean): 'attack' | 'block' | null {
  const c = table.state?.cards[id];
  if (!c || c.zone !== 'Battlefield' || !c.creature || c.controller !== table.localId) return null;
  if (table.isDeclaringAttack()) {
    if (c.attacking) return 'attack';
    if (c.tapped) return null;
    if (strict && (c.sick || c.keywords?.includes('Defender'))) return null;
    return 'attack';
  }
  if (table.isDeclaringBlock() && !c.tapped && !c.attacking && !c.cantBlock) return 'block';
  return null;
}

/** Card names for a message, with repeats counted: "Soldier Token ×5, Elspeth's Knight". */
function nameList(ids: number[]): string {
  const counts = new Map<string, number>();
  for (const id of ids) {
    const name = table.state?.cards[id]?.name || 'a creature';
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].map(([n, k]) => (k > 1 ? `${n} ×${k}` : n)).join(', ');
}

/**
 * Forge turns down an illegal declaration without a word: once the table has caught up with Forge (so a
 * declaration still animating in isn't mistaken for one refused), name the creatures that didn't make it.
 */
function reportRefused(ids: number[], stillDeclaring: () => boolean, made: (s: GameState, id: number) => boolean, say: (names: string) => string): void {
  let tries = 0;
  const check = () => {
    if ((draining || queue.length > 0) && ++tries < 10) {
      setTimeout(check, 300);
      return;
    }
    const now = table.state;
    if (!now || !stillDeclaring()) return;
    const refused = ids.filter((id) => now.cards[id] && !made(now, id));
    if (refused.length) hud.toast(say(nameList(refused)), 'message');
  };
  setTimeout(check, 700);
}

/** Send creatures (one, or a box-selected group) to attack a player, planeswalker or battle. */
function attackWith(ids: number[], target: AimTarget): void {
  const s = table.state;
  if (!s) return;
  const aimedThere = (st: GameState, id: number) => {
    const engaged = st.combat?.find((a) => a.attacker === id);
    return !!engaged && ('player' in target ? engaged.defender?.player === target.player : engaged.defender?.card === target.card);
  };
  const go = ids.filter((id) => !aimedThere(s, id));
  if (!go.length) return;
  // Forge attacks the "current defender": take creatures out that are attacking elsewhere, pick the
  // defender, then send them all in
  for (const id of go) if (s.cards[id]?.attacking) bridge.act({ action: 'card', id });
  bridge.act('player' in target ? { action: 'player', id: target.player } : { action: 'card', id: target.card });
  for (const id of go) bridge.act({ action: 'card', id });
  attackGroup = [];
  sfx.click();
  reportRefused(go, () => table.isDeclaringAttack(), aimedThere, (names) => `Couldn't attack with ${names}`);
}

/** Send creatures (one, or a box-selected group) to block an attacker. */
function blockWith(ids: number[], attackerId: number): void {
  const s = table.state;
  if (!s) return;
  const attacker = s.cards[attackerId];
  const blocks = (st: GameState, id: number) => !!st.combat?.find((a) => a.attacker === attackerId)?.blockers.includes(id);
  let go = ids.filter((id) => !blocks(s, id));
  // only flyers and reach can block a flyer: say so rather than sending blocks Forge will refuse
  if (attacker?.flying) {
    const grounded = go.filter((id) => !s.cards[id]?.flying && !s.cards[id]?.keywords?.includes('Reach'));
    if (grounded.length) {
      hud.toast(`${nameList(grounded)} can't block ${attacker.name}: it has flying, so only creatures with flying or reach can`, 'message');
      go = go.filter((id) => !grounded.includes(id));
    }
  }
  if (!go.length) return;
  // a creature already blocking another attacker moves over to this one (right-click takes it out of combat)
  for (const id of go) if (s.cards[id]?.blocking) bridge.act({ action: 'card', id, button: 3 });
  // Forge blocks the "current attacker": pick the attacker, then the blockers
  bridge.act({ action: 'card', id: attackerId });
  for (const id of go) bridge.act({ action: 'card', id });
  sfx.click();
  reportRefused(go, () => table.isDeclaringBlock(), blocks, (names) => `${names} can't block ${attacker?.name ?? 'that attacker'}`);
}

/** How the table should behave for this player: their stops, full control and automation, for the bridge. */
function sendOptions(): void {
  const on = (v: string) => v === 'on';
  bridge.options({
    stops: stopsNow(),
    fullControl: fullControl() !== 'off',
    autoPassOwn: on(settings.autoPassOwn),
    autoTriggers: on(settings.autoTriggers),
    autoReplacements: on(settings.autoReplacements),
    autoDamage: on(settings.autoDamage),
    warnings: on(settings.warnings),
    confirmCosts: on(settings.confirmCosts),
    autoDecisions: on(settings.autoDecisions),
    autoDecisionScope: settings.autoDecisionScope,
  });
}
onStops(sendOptions);
onSettings(sendOptions);

/** A target that's probably a mistake (something harmful at yourself, a card with ward) asks first. */
function sureOfTarget(t: { card?: number; player?: number }, go: () => void): void {
  const p = table.prompt;
  if (settings.warnings === 'off' || p.input !== 'InputSelectTargets') return go();
  if (t.player != null && t.player === table.localId && p.harmful) {
    return hud.confirmChoice('Target yourself?', 'This looks like something you’d aim at an opponent.', 'Target me', go);
  }
  const c = t.card != null ? table.state?.cards[t.card] : undefined;
  const picked = table.selection.chosen.some((r) => r?.card === t.card);
  // destroying or damaging your own permanent, when an opponent's would do: probably a slip (with convoke, often a
  // click meant to tap the creature, which comes after the targets)
  const theirsToo = table.selection.cards.some((id) => table.state?.cards[id]?.controller !== table.localId);
  if (c && !picked && p.hurtsCard && theirsToo && table.selection.cards.includes(c.id) && c.zone === 'Battlefield' && c.controller === table.localId) {
    const why = p.tapsFor
      ? ` To tap it for ${p.tapsFor}, choose the target first: the ${p.tapsFor === 'Convoke' ? 'creatures' : 'artifacts'} to tap come next.`
      : '';
    return hud.confirmChoice(`Target your own ${c.name}?`, `This looks like something you’d aim at an opponent’s card.${why}`, 'Target it anyway', go, c);
  }
  if (c && !picked && table.selection.cards.includes(c.id) && c.zone === 'Battlefield' && c.controller !== table.localId && c.ward) {
    return hud.confirmChoice(`${c.name} has ward`, 'Your spell or ability will be countered unless you pay its ward cost.', 'Target it anyway', go, c);
  }
  go();
}

/**
 * The convoke prompt's buttons (Auto / Done / Mana only) go on to the payment for whatever the creatures left: it's
 * paid automatically, however long the player took over which creatures to tap.
 */
function afterConvoke(): void {
  if (table.prompt.input === CONVOKE_INPUT) armAutoPay(true);
}

hud.bind({
  ok: () => {
    afterConvoke();
    bridge.act({ action: 'ok' });
  },
  cancel: () => {
    afterConvoke();
    bridge.act({ action: 'cancel' });
  },
  // a plate click picks that player when the engine is asking for one; otherwise the camera goes to
  // their side (clicking the player already shown goes back to the whole table)
  player: (id) => {
    // a box-selected group of attackers goes at the opponent whose portrait was clicked
    if (table.group.size) {
      const ids = [...table.group];
      table.clearGroup();
      if (table.isDeclaringAttack() && id !== table.localId) return attackWith(ids, { player: id });
    }
    if (!director.multiplayer || table.targetablePlayers().has(id)) return pickPlayer(id);
    if (director.isShowing(id)) director.showTable();
    else director.focusPlayer(id);
  },
  // the turn as shown: a pass meant for a turn that has already ended is dropped, rather than skipping the next one
  passTurn: () => bridge.act({ action: 'passUntilEndOfTurn', turn: table.state?.turn }),
  resumeTurn: () => bridge.act({ action: 'resumeTurn' }),
  passUntilNextTurn: () => bridge.act({ action: 'passUntilNextTurn' }),
  forgetOrders: () => bridge.act({ action: 'forgetOrders' }),
  autoYield: (key, on) => bridge.autoYield(key, on),
  triggerDecision: (key, decision) => bridge.triggerDecision(key, decision),
  autoDecisionsClear: () => bridge.autoDecisionsClear(),
  clearBlocks: () => {
    for (const c of Object.values(table.state?.cards ?? {})) {
      if (c.zone === 'Battlefield' && c.controller === table.localId && c.blocking) bridge.act({ action: 'card', id: c.id, button: 3 });
    }
  },
  anchor: (o) => {
    if (o.player != null) return hud.badgeCenter(o.player);
    const c = o.card != null ? table.state?.cards[o.card] : undefined;
    const at = c?.zone === 'Battlefield' ? table.cardWorld(c.id) : null;
    return at ? table.toScreen(at.clone()) : null;
  },
  concede: () => bridge.act({ action: 'concede' }),
  undo: () => bridge.act({ action: 'undo' }),
  payLife: () => {
    const lp = table.prompt.lifePay;
    if (lp) bridge.act({ action: 'player', id: lp.player });
  },
  exitToMenu: () => exitToMenu(),
  restart: () => bridge.restart(),
  vote: (agree) => bridge.restartVote(agree),
  soloTable: () => (table.state?.players ?? []).filter((p) => !p.ai).length <= 1,
  resolveAll: () => startResolveAll(),
  useFloating: () => bridge.act({ action: 'floating' }),
  tapAll: () => bridge.act({ action: 'tapAll' }),
});

const input = new Input(stage, table, {
  clickCard: (id, button) => {
    // a dialog stepped aside to show the table: looking only
    if (document.querySelector('.modal:not(.out)')) return;
    // a box-selected group: a click on something it can go at sends it there (an attacker to block, an
    // opponent's card or planeswalker to attack); any other click lets go of the group
    if (table.group.size && button === 1) {
      const ids = [...table.group];
      const member = table.group.has(id);
      table.clearGroup();
      const c = table.state?.cards[id];
      if (!member && c && table.isDeclaringBlock() && c.attacking) return blockWith(ids, id);
      if (!member && c && table.isDeclaringAttack() && c.zone === 'Battlefield' && c.controller != null && c.controller !== table.localId) {
        return attackWith(ids, /Planeswalker|Battle/.test(c.typeLine ?? '') ? { card: id } : { player: c.controller });
      }
      if (member) return;
    } else if (table.group.size) table.clearGroup();
    // a card in your "playable from exile" band: played when it can be (or picked, when a choice wants it);
    // otherwise the click does nothing (hover shows it), rather than opening its owner's exile pile
    const meNow = table.state?.players.find((p) => p.id === table.localId);
    if (meNow?.exilePlayable?.includes(id) && table.state?.cards[id]?.zone === 'Exile') {
      if (button !== 1) return;
      if (table.selection.actionable.includes(id)) {
        armAutoPay();
        bridge.act({ action: 'card', id, button });
      } else if (table.selection.cards.includes(id)) {
        bridge.act({ action: 'card', id, button });
      }
      return;
    }
    // a graveyard or exile card you can't use right now opens that whole pile
    const pileCard = table.state?.cards[id];
    const usableNow = table.selection.cards.includes(id) || table.selection.actionable.includes(id);
    if (button === 1 && pileCard && (pileCard.zone === 'Graveyard' || pileCard.zone === 'Exile')) {
      // piles are drawn stacked, so a click lands on the top card: when more than one card in the pile could be
      // used (Animate Dead's targets), open the pile and let the player choose rather than taking the top one
      const pileOwner = table.state?.players.find((p) => p.id === (pileCard.owner ?? pileCard.controller));
      const zoneIds = pileOwner?.zones[pileCard.zone] ?? [];
      const usableInPile = zoneIds.filter((z) => table.selection.cards.includes(z) || table.selection.actionable.includes(z)).length;
      // (a hit-counter card lies on its own in the middle of the table, not in the pile: a click picks it)
      const inHitRow = pileCard.zone === 'Exile' && hitCounters(pileCard) > 0;
      if (!usableNow || (usableInPile > 1 && !inHitRow)) {
        openPile(pileCard.owner ?? pileCard.controller, pileCard.zone);
        return;
      }
    }
    const stackItem = table.stackItemFor(id);
    const targetsStack = stackItem != null && table.selection.targets.some((t) => t?.stack === stackItem);
    if (targetsStack) {
      bridge.act({ action: 'stack', id: stackItem! });
      return;
    }
    // aiming at a player but clicked one of their cards (that isn't itself a choice): target the player
    const sel = table.selection;
    const owner = table.cards.get(id)?.state.controller;
    // (a planeswalker or battle you're declaring attacks on is clicked itself)
    const attackable = table.isDeclaringAttack() && /Planeswalker|Battle/.test(table.cards.get(id)?.state.typeLine ?? '');
    if (!sel.cards.includes(id) && !attackable && owner != null && table.targetablePlayers().has(owner)) {
      pickPlayer(owner);
      return;
    }
    if (attackable && owner !== table.localId) {
      chooseDefender(() => bridge.act({ action: 'card', id }));
      return;
    }
    if (table.isDeclaringAttack()) {
      // a stack of identical creatures, several of which could attack: how many? (Arena's number row)
      const mates = button === 1 && settings.attackCount === 'on' ? stackMates(id).filter((m) => declarable(m, true) === 'attack' && !table.state?.cards[m]?.attacking) : [];
      if (mates.length >= 2 && mates.includes(id)) {
        const name = table.state?.cards[id]?.name ?? 'creature';
        countPicker(`How many ${/s$/i.test(name) ? name : `${name}s`} attack?`, mates.length, (n) => {
          if (!table.isDeclaringAttack()) return;
          for (const m of [id, ...mates.filter((x) => x !== id)].slice(0, n)) {
            trackAttacker(m);
            bridge.act({ action: 'card', id: m });
          }
        });
        return;
      }
      trackAttacker(id);
      bridge.act({ action: 'card', id, button });
      return;
    }
    // casting from hand or activating a non-land permanent arms auto-pay for the payment prompt that follows;
    // tapping a land for mana (picking colours up front) doesn't
    const c = table.cards.get(id)?.state;
    const paying = payingNow();
    if (c && !paying && button === 1 && !c.land && (table.isLocalHand(id) || c.zone === 'Battlefield' || c.zone === 'Command' || c.zone === 'Library')) {
      armAutoPay();
    }
    sureOfTarget({ card: id }, () => bridge.act({ action: 'card', id, button }));
  },
  clickTable: (pid) => {
    if (document.querySelector('.modal:not(.out)')) return;
    if (table.targetablePlayers().has(pid)) pickPlayer(pid);
  },
  // clicking an opponent's side sends a box-selected group of attackers at them; anywhere else lets go of it
  clickEmpty: (pid) => {
    if (!table.group.size) return false;
    const ids = [...table.group];
    table.clearGroup();
    const opponent = pid != null && pid !== table.localId && !table.state?.players.find((p) => p.id === pid)?.lost;
    if (!opponent || !table.isDeclaringAttack()) return true;
    attackWith(ids, { player: pid! });
    return true;
  },
  // ---- box-selecting creatures to attack or block with together ----
  canBoxSelect: () => table.isDeclaringAttack() || table.isDeclaringBlock(),
  boxSelect: (rect, additive) => {
    const inBox = table.creaturesInRect(rect);
    const ids = inBox.filter((id) => declarable(id, true) != null);
    // say why creatures inside the box were left out, when that's all there was
    if (!ids.length && inBox.length) {
      const why = inBox.map((id) => table.state!.cards[id]).find((c) => c && (table.isDeclaringBlock() ? c.cantBlock : c.sick));
      hud.toast(why ? `${why.name} can't ${table.isDeclaringBlock() ? 'block' : 'attack this turn'}` : 'None of those creatures can be declared right now', 'message');
    }
    if (ids.length || !additive) table.setGroup(ids, additive);
    if (ids.length) sfx.click();
  },
  // ---- dragging attackers onto players/planeswalkers and blockers onto attackers (Arena style) ----
  aimKind: (id) => {
    const kind = declarable(id, false);
    // Starscape Cleric and friends: say why instead of starting a drag Forge will refuse
    const c = table.state?.cards[id];
    if (!kind && c && table.isDeclaringBlock() && c.controller === table.localId && c.creature && c.zone === 'Battlefield' && c.cantBlock) {
      hud.toast(`${c.name} can't block`, 'message');
    }
    return kind;
  },
  aimTarget: (kind, _from, cardId, plate, point) => {
    const s = table.state;
    if (!s) return null;
    const opponent = (pid: number | null | undefined) => pid != null && pid !== table.localId && !s.players.find((p) => p.id === pid)?.lost;
    if (kind === 'block') {
      // blockers go onto attacking creatures
      const c = cardId != null ? s.cards[cardId] : undefined;
      return c?.attacking ? { card: cardId! } : null;
    }
    if (plate != null) return opponent(plate) ? { player: plate } : null;
    if (cardId != null) {
      const c = s.cards[cardId];
      if (c && c.zone === 'Battlefield' && opponent(c.controller)) {
        // a planeswalker or battle is attacked itself; any other card of theirs means them
        return /Planeswalker|Battle/.test(c.typeLine ?? '') ? { card: cardId } : { player: c.controller! };
      }
    }
    const side = point ? table.playerAt(point) : null;
    return opponent(side) ? { player: side! } : null;
  },
  aimMove: (kind, from, target, point) => {
    if (!point && !target) {
      table.showAim(null, null, kind, null);
      hud.aimPlate(null);
      return;
    }
    const to = target && 'player' in target ? table.playerArrowEnd(target.player) : target && 'card' in target ? table.cardWorld(target.card) : point;
    // dragging one of a box-selected group drags them all
    table.showAim(table.group.has(from) ? [...table.group] : from, to, kind, target && 'card' in target ? target.card : null);
    hud.aimPlate(target && 'player' in target ? target.player : null);
  },
  aimDrop: (kind, from, target) => {
    const ids = table.group.has(from) ? [...table.group] : [from];
    table.clearGroup();
    if (kind === 'attack') attackWith(ids, target);
    else if ('card' in target) blockWith(ids, target.card);
  },
  hover: (id) => {
    const inHand = id != null && table.isLocalHand(id);
    if (inHand && id !== table.hoveredHand) sfx.hover();
    table.hoveredHand = inHand ? id : null;
    hud.handFocus(inHand);
    // your commander by the hand grows in place, so it needs no zoom either
    const inCommand = id != null && table.isLocalCommand(id);
    table.hoveredCommand = inCommand ? id : null;
    // a pile of lands or tokens under the pointer fans out to pick from
    table.hoverFan(id);
    table.relayout(0.16);
    // an ability's card in the stack's fan: its source's card, with what the ability does
    const ability = id != null ? table.abilityAt(id) : null;
    // a card in the stack's fan shows what it targets
    table.focusStack(id != null ? table.stackItemAtPick(id) : null);
    if (ability) {
      hud.showZoom(ability.card, 'left', [`${ability.kind}: ${ability.text}`]);
      return;
    }
    const card = id != null ? table.cards.get(id)?.state ?? null : null;
    hud.showZoom(inHand || inCommand ? null : card, 'left', card ? stackNotes(card) : []);
  },
  // a finger can't hover, so a held one reads the card large: your hand's cards too, which a mouse grows in place
  inspect: (id) => {
    const ability = id != null ? table.abilityAt(id) : null;
    if (ability) return hud.showZoom(ability.card, 'left', [`${ability.kind}: ${ability.text}`]);
    const card = id != null ? table.cards.get(id)?.state ?? null : null;
    hud.showZoom(card, 'left', card ? stackNotes(card) : []);
  },
});

/** the prompt's column of buttons at the lower right with its margin (style.css .prompt), and a gap, in pixels */
const BUTTONS_W = 28 + 200 + 16;

/**
 * How far up from the bottom of the window the top of your hand reaches, in pixels, plus a small gap: your
 * badge sits there. The hand lives in camera space (HAND), so this follows the camera's field of view,
 * which widens on narrow windows.
 */
function handTopFromBottom(): number {
  const top = HAND.baseY + (CARD_H * HAND.scale) / 2;
  const halfH = Math.tan(THREE.MathUtils.degToRad(stage.camera.fov / 2)) * HAND.distance;
  return (0.5 + top / halfH / 2) * window.innerHeight + 6;
}

/** Tabletalk: bubbles at the badges and the chat at the lower left, in a game that has it on. */
const talk = new TableTalk(document.getElementById('hud')!, (id) => hud.badgeCenter(id), (id) => id === table.localId, (text) => bridge.talk(text), (id, accept) => bridge.answerOffer(id, accept),
  () => ({ id: table.localId, name: table.state?.players.find((p) => p.id === table.localId)?.name ?? 'You' }));
stage.onTick(() => talk.follow());
stage.onTick((dt) => stepAmbient(dt));

// player plates track their table anchors every frame
stage.onTick(() => {
  const s = table.state;
  if (!s) return;
  const screen = new Map<number, { x: number; y: number }>();
  for (const p of s.players) {
    const w = table.playerWorld(p.id);
    if (w) screen.set(p.id, table.toScreen(new THREE.Vector3(w.x, w.y, w.z)));
  }
  hud.updatePlayers(table.shownState() ?? s, table.localId, screen, table.targetablePlayers(), table.currentDefender());
  // the hand stops short of the prompt's buttons
  if (fitHand(1 - (2 * BUTTONS_W) / window.innerWidth, stage.camera.fov, stage.camera.aspect)) table.relayout(0);
  hud.placeYou(table.localId, handTopFromBottom());
  table.followStackRoom();
  hud.setStackFanShown(table.stackFanShown());
  // the "Playable from exile" label rides on the band's left end
  const strip = inGame ? exileStripAnchor(table.shownState() ?? s, table.localId) : null;
  if (strip) {
    const at = table.toScreen(strip);
    exileLabel.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px) translateY(-100%)`;
  }
  exileLabel.classList.toggle('show', !!strip);
  // each owner's group of hit-counter cards in the middle of the table: whose, and how many
  const hits = inGame ? hitCounterRow(table.shownState() ?? s, table.localId).labels : [];
  while (hitLabels.length < hits.length) {
    const el = document.createElement('div');
    el.className = 'exile-label hit-label';
    document.getElementById('hud')!.append(el);
    hitLabels.push(el);
  }
  hitLabels.forEach((el, i) => {
    const h = hits[i];
    el.classList.toggle('show', !!h);
    if (!h) return;
    const text = `${h.owner.id === table.localId ? 'Yours' : h.owner.name} · ${h.count} hit card${h.count === 1 ? '' : 's'}`;
    if (el.textContent !== text) el.textContent = text;
    const at = table.toScreen(h.at);
    el.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px) translateY(-100%)`;
  });
});

/** The labels over the owners' groups of exiled cards with hit counters, in the middle of the table. */
const hitLabels: HTMLDivElement[] = [];

/** The label over the band of cards you may play from exile (Tinybones' stash, impulse draw). */
const exileLabel = document.createElement('div');
exileLabel.className = 'exile-label';
exileLabel.textContent = 'Playable from exile';
document.getElementById('hud')!.append(exileLabel);

/**
 * How many cards a hovered battlefield stack holds ("5 in this stack"), and for lands how many of that land
 * the player has in all, since tapped and untapped ones sit in separate stacks ("7 Swamps, 5 untapped").
 */
function stackNotes(card: CardState): string[] {
  const s = table.state;
  if (!s || card.zone !== 'Battlefield') return [];
  if (card.preparedSpell) return [`Prepared: ${card.preparedSpell} (click to cast)`];
  const attached = (id: number) => Object.values(s.cards).filter((c) => c.attachedTo === id && c.zone === 'Battlefield').length;
  const key = stackKey(card, attached(card.id));
  if (key == null) return [];
  const mine = (s.players.find((p) => p.id === card.controller)?.zones.Battlefield ?? []).map((id) => s.cards[id]).filter((c): c is CardState => !!c);
  const inStack = mine.filter((c) => stackKey(c, attached(c.id)) === key).length;
  const notes: string[] = [];
  if (inStack > 1) notes.push(`${inStack} in this stack`);
  if (card.land) {
    const same = mine.filter((c) => c.name === card.name);
    const untapped = same.filter((c) => !c.tapped).length;
    if (same.length > inStack) notes.push(`${same.length} ${card.name}${same.length > 1 && !/s$/.test(card.name ?? '') ? 's' : ''}, ${untapped} untapped`);
  }
  return notes;
}

/** The cards drawn in one battlefield stack with this one (itself included), when it's in a stack. */
function stackMates(id: number): number[] {
  const s = table.state;
  const card = s?.cards[id];
  if (!s || !card || card.zone !== 'Battlefield') return [];
  const attached = (x: number) => Object.values(s.cards).filter((c) => c.attachedTo === x && c.zone === 'Battlefield').length;
  const key = stackKey(card, attached(id));
  if (key == null) return [];
  const mine = s.players.find((p) => p.id === card.controller)?.zones.Battlefield ?? [];
  return mine.filter((x) => s.cards[x] && stackKey(s.cards[x]!, attached(x)) === key);
}

function openPile(pid: number | null, zone: 'Graveyard' | 'Exile'): void {
  const s = table.state;
  const p = s?.players.find((x) => x.id === pid);
  if (!s || !p) return;
  const cards = p.zones[zone].map((id) => s.cards[id]).filter((c): c is NonNullable<typeof c> => !!c);
  const usable = new Set([...table.selection.cards, ...table.selection.actionable].filter((id) => p.zones[zone].includes(id)));
  const whose = p.id === table.localId ? 'Your' : `${p.name}'s`;
  hud.showPile(`${whose} ${zone === 'Graveyard' ? 'graveyard' : 'exile'}`, cards, usable, (id) => bridge.act({ action: 'card', id }));
}

// ---- camera views (multiplayer) ----
function refreshViewBar(): void {
  if (!director.multiplayer || !table.state) return hud.viewBar(null, viewHandlers);
  // each name with its deck's Commander bracket, e.g. "Quill (B3)"
  const names = new Map(table.state.players.map((p) => [p.id, p.bracket ? `${p.name} (${p.bracket.label})` : p.name]));
  const showing = director.isShowing('table') ? 'table' : director.seats.find((f) => director.isShowing(f.playerId))?.playerId ?? null;
  hud.viewBar({ seats: director.seats.map((f) => ({ id: f.playerId, name: names.get(f.playerId) ?? '?', local: f.local })), showing, auto: director.auto }, viewHandlers);
}
const viewHandlers = {
  table: () => director.showTable(),
  seat: (id: number) => director.focusPlayer(id),
  auto: (on: boolean) => director.setAuto(on),
};
director.onChange = refreshViewBar;
// a table of three or four down to two closes up into a duel: the camera glides along, then becomes a duel's
table.onReseat = (seconds) => director.reseat(seconds);
table.onReseated = () => table.state && director.reseated(table.state, table.localId);

window.addEventListener('keydown', (e) => {
  // Escape lets go of a box-selected group
  if (e.key === 'Escape' && table.group.size && !document.querySelector('.modal')) {
    table.clearGroup();
    return;
  }
  if (!director.multiplayer || e.metaKey || e.ctrlKey || e.altKey) return;
  if (document.querySelector('.modal') || (e.target as HTMLElement).closest?.('input, textarea, select')) return;
  if (e.key === '0' || e.key === '`') director.showTable();
  else if (/^[1-4]$/.test(e.key)) {
    const seat = director.seats[Number(e.key) - 1];
    if (seat) director.focusPlayer(seat.playerId);
  } else if (e.key === 'c' || e.key === 'C') director.setAuto(!director.auto);
});

// wheel in over a player's side to look at it, wheel out for the whole table
let wheelAt = 0;
stage.renderer.domElement.addEventListener(
  'wheel',
  (e) => {
    if (!director.multiplayer) return;
    e.preventDefault();
    const now = performance.now();
    if (now - wheelAt < 450 || Math.abs(e.deltaY) < 4) return;
    wheelAt = now;
    if (e.deltaY > 0) return director.showTable();
    const hit = input.tablePoint(e.clientX, e.clientY);
    const pid = hit ? table.playerAt(hit) : null;
    if (pid != null) director.focusPlayer(pid);
  },
  { passive: false },
);

// the full app talks to the rules engine on this computer; the relay's page connects once a code is entered
if (!onRelay) bridge.connect();
showMenu();

// dev-only hook so the headless driver (scratch tooling) can read state and act like a player
if (import.meta.env.DEV) (window as unknown as { __debug: unknown }).__debug = { table, bridge, input, stage, sfx, director, deckSetup, gsap, queue: () => ({ pending: queue.length, draining }), autoPayArmed: () => performance.now() < autoPayUntil };
