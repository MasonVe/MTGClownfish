import type { BracketInfo, BracketTag, DeckInfo, GameplanInfo, LobbyDeckInfo, PreconInfo, SeatDeckSpec } from '../protocol';
import type { Bridge } from '../net';
import { cardArtUrl } from '../scene/textures';
import { ENVIRONMENTS } from '../scene/environments';
import { setSetting, settings } from '../settings';
import { prepareAhead } from '../cards/warmup';
import { BRACKETS, EdhrecDown, randomDeck, type Bracket, type EdhrecDeck } from './edhrec';
import { askYes, buildIn, buildOut, closeModal } from './buildin';

/**
 * Game setup: a name and a deck for every seat: a random Forge precon, a precon you pick (by commander),
 * or a list pasted from Moxfield (or MTGA / MTGO / plain text). Pasted decks are kept in this browser
 * so they can be picked again.
 */

export type Format = 'constructed' | 'commander';

export interface SavedDeck {
  id: string;
  name: string;
  list: string;
  format: Format;
  commanders: string[];
  colors: string[];
  count: number;
  face?: { name: string; set: string; cn: string };
  savedAt: number;
}

/** null = random precon, "precon:<name>" = that precon, otherwise a saved deck's id */
type SeatChoice = string | null;

export interface GameSetup {
  format: Format;
  players: number;
  decks: (SeatDeckSpec | null)[];
  /** what each seat is called (index 0 is you) */
  names: string[];
  /** Tabletalk: the AI opponents chat, and can be talked to */
  talk?: boolean;
  /** how savvy the AI opponents are */
  skill?: AiSkill;
}

/** How savvy the AI opponents are (the bridge's AiSkill). */
export type AiSkill = 'easy' | 'medium' | 'hard' | 'expert';

const SKILLS: { id: AiSkill; label: string; hint: string }[] = [
  { id: 'easy', label: 'Easy', hint: 'Plays by simple rules, without thinking ahead. Spends removal on whatever it sees.' },
  { id: 'medium', label: 'Medium', hint: 'Thinks a little ahead. Saves removal for the cards players hate most, but attacks loosely.' },
  { id: 'hard', label: 'Hard', hint: 'Thinks well ahead, and goes after whoever is the biggest threat: the strongest board, the most hated cards, the commander doing the damage.' },
  { id: 'expert', label: 'Expert', hint: 'Thinks furthest ahead and plays safe sooner. Always turns on the biggest threat. Takes a little longer over its turns.' },
];

const PRECON = 'precon:';
const PRECON_INFO_KEY = 'mtg-tabletop.preconInfo';
const NAMES_KEY = 'mtg-tabletop.aiNames';

/** opponents' default names (original, picked at random; each can be renamed on the seat screen) */
const AI_NAMES = [
  'Morwen', 'Aldric', 'Isolde', 'Corvin', 'Brannoc', 'Seraphine', 'Vesna', 'Old Maud', 'Halvard', 'Ysolde',
  'Kestrel', 'Dorian', 'Rook', 'Sable', 'Quill', 'Mirela', 'Tobiah', 'Wren', 'Garrick', 'Liora',
  'Thessaly', 'Marrow', 'Ansel', 'Petra', 'Fenwick', 'Odile', 'Caspian', 'Nerys', 'Bastian', 'Juniper',
];

function randomNames(n: number, avoid: string[] = []): string[] {
  const pool = AI_NAMES.filter((x) => !avoid.includes(x));
  const out: string[] = [];
  while (out.length < n && pool.length) out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  return out;
}

/** a precon's details, kept for the ones chosen so their seat tile can show them before the list loads */
function preconInfo(name: string): PreconInfo | undefined {
  return load<Record<string, PreconInfo>>(PRECON_INFO_KEY, {})[name];
}

function rememberPrecon(p: PreconInfo): void {
  const all = load<Record<string, PreconInfo>>(PRECON_INFO_KEY, {});
  all[p.name] = p;
  save(PRECON_INFO_KEY, all);
}

/** "Abzan Armor [TDC] [2025]" → "Abzan Armor", "TDC 2025" */
function splitPreconName(name: string): { title: string; tag: string } {
  const tags = [...name.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]);
  return { title: name.replace(/\s*\[[^\]]+\]/g, '').trim() || name, tag: tags.join(' ') };
}

const DECKS_KEY = 'mtg-tabletop.decks';
/** opponents' gameplans, by seat choice (a saved deck's id or "precon:<name>") */
const GAMEPLANS_KEY = 'mtg-tabletop.gameplans';
/** the player's Claude API key, kept in this browser only; the local bridge uses it to call Claude */
const CLAUDE_KEY = 'mtg-tabletop.claudeKey';

function gameplanFor(choice: SeatChoice): string {
  return choice ? load<Record<string, string>>(GAMEPLANS_KEY, {})[choice] ?? '' : '';
}

function setGameplan(choice: string, text: string): void {
  const all = load<Record<string, string>>(GAMEPLANS_KEY, {});
  if (text.trim()) all[choice] = text.trim();
  else delete all[choice];
  save(GAMEPLANS_KEY, all);
}

/** The Claude API key the player saved, if any (sent along when a game starts, for plans not made yet). */
export function claudeKey(): string {
  return load<string>(CLAUDE_KEY, '');
}
/** the bracket last asked for in a random EDHREC deck */
const BRACKET_KEY = 'mtg-tabletop.edhrecBracket';
const TALK_KEY = 'mtg-tabletop.tabletalk';
const SKILL_KEY = 'mtg-tabletop.aiSkill';
export function aiSkill(): AiSkill {
  const s = load<string>(SKILL_KEY, 'hard');
  return SKILLS.some((k) => k.id === s) ? (s as AiSkill) : 'hard';
}
export function setAiSkill(s: AiSkill): void {
  save(SKILL_KEY, s);
}

/** The AI skill choice, as on both setup screens: a button per level and a line on what the chosen one does. */
export function skillRow(current: AiSkill, onChange: (s: AiSkill) => void): HTMLElement {
  const row = h('div', 'env-row skill-row');
  row.append(h('div', 'env-label', 'AI skill'));
  const right = h('div', 'skill-choice');
  const seg = h('div', 'seg');
  const hint = h('div', 'skill-hint');
  const paint = (id: AiSkill) => {
    for (const b of seg.children) b.classList.toggle('on', (b as HTMLElement).dataset.skill === id);
    hint.textContent = SKILLS.find((k) => k.id === id)!.hint;
  };
  for (const k of SKILLS) {
    const b = h('button', '', k.label);
    b.dataset.skill = k.id;
    b.onclick = () => {
      paint(k.id);
      onChange(k.id);
    };
    seg.append(b);
  }
  paint(current);
  right.append(seg, hint);
  row.append(right);
  return row;
}
export function tabletalkOn(): boolean {
  return load<boolean>(TALK_KEY, false);
}
export function setTabletalk(on: boolean): void {
  save(TALK_KEY, on);
}

/** The Tabletalk choice, as on both setup screens. */
export function tabletalkRow(on: boolean, onChange: (on: boolean) => void): HTMLElement {
  const row = h('label', 'talk-option');
  const box = h('input');
  box.type = 'checkbox';
  box.id = 'tabletalk-option';
  box.checked = on;
  box.onchange = () => onChange(box.checked);
  const text = h('span', 'talk-option-text');
  text.append(h('b', '', 'Tabletalk'), h('span', '', 'AI opponents chat, and you can bargain with them. Uses your Claude API key during the game.'));
  row.append(box, text);
  return row;
}

/**
 * Where the game is played (settings.environment): a picture for each environment, the chosen one lit. It's a
 * setting of this device, so it holds for the next game too, and the table changes at once if one is showing.
 */
export function environmentRow(): HTMLElement {
  const row = h('div', 'env-row');
  row.append(h('div', 'env-label', 'Battlefield'));
  const opts = h('div', 'env-options');
  const paint = () => {
    for (const b of opts.children) b.classList.toggle('on', (b as HTMLElement).dataset.env === settings.environment);
  };
  for (const e of ENVIRONMENTS) {
    const b = h('button', 'env-opt');
    b.dataset.env = e.id;
    b.title = e.blurb;
    b.setAttribute('aria-label', `${e.name}: ${e.blurb}`);
    const img = h('img', 'env-thumb');
    img.src = e.thumb;
    img.alt = '';
    img.draggable = false;
    b.append(img, h('span', 'env-name', e.name));
    b.onclick = () => {
      setSetting('environment', e.id);
      paint();
    };
    opts.append(b);
  }
  paint();
  row.append(opts);
  return row;
}

const seatsKey = (format: Format, players: number) => `mtg-tabletop.seats.${format}.${players}`;

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function save(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private window or storage full: decks just aren't remembered */
  }
}

export function savedDecks(): SavedDeck[] {
  return load<SavedDeck[]>(DECKS_KEY, []);
}

function storeDeck(deck: SavedDeck): void {
  const all = savedDecks().filter((d) => d.id !== deck.id);
  all.unshift(deck);
  save(DECKS_KEY, all);
}

function deleteDeck(id: string): void {
  save(DECKS_KEY, savedDecks().filter((d) => d.id !== id));
}

export function specFor(deck: SavedDeck): SeatDeckSpec {
  return { list: deck.list, name: deck.name, commanders: deck.commanders };
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

const PIP: Record<string, string> = { W: '#f3ead0', U: '#4f9fe6', B: '#8d7f8f', R: '#e8624a', G: '#4fb36a' };

function pips(colors: string[]): HTMLElement {
  const el = h('div', 'pips');
  for (const c of colors.length ? colors : ['C']) {
    const p = h('span', 'deck-pip');
    p.style.background = PIP[c] ?? '#b9b2a6';
    p.title = c;
    el.append(p);
  }
  return el;
}

function setArt(el: HTMLElement, face: SavedDeck['face'] | undefined): void {
  if (!face) return;
  void cardArtUrl({ id: -1, owner: null, controller: null, zone: null, tapped: false, visible: true, name: face.name, set: face.set, cn: face.cn }).then((url) => {
    if (url) el.style.backgroundImage = `url("${url}")`;
  });
}

/** saved decks' brackets, worked out by the engine once a run (a deck saved again is checked again) */
const deckBrackets = new Map<string, BracketTag | null>();
const bracketKey = (d: SavedDeck) => `${d.id}@${d.savedAt}`;
/** decks are checked one after another */
let bracketQueue: Promise<unknown> = Promise.resolve();

/** how many decks the picker shows at once (three across, four down) */
const PAGE = 12;

/** the bracket filter's choices: brackets 1 and 2 allow the same cards, so they're one */
const LEVELS = [
  { level: 2, label: 'B1–2' },
  { level: 3, label: 'B3' },
  { level: 4, label: 'B4' },
  { level: 5, label: 'B5' },
];
const levelOf = (b: BracketTag) => Math.max(2, b.level);

/** The bracket's small badge, on the corner of a deck tile's art. */
function bracketBadge(tile: HTMLElement, b: BracketTag | null | undefined): void {
  if (!b) return;
  const el = h('span', `deck-bracket lvl-${b.level}`, b.label);
  el.title = b.level <= 2 ? 'Bracket 1 or 2' : `Bracket ${b.level} · ${b.name}`;
  tile.querySelector('.deck-art')?.append(el);
}

const SEAT_HUES = [8, 120, 200, 285];

export class DeckSetup {
  constructor(
    private readonly root: HTMLElement,
    private readonly bridge: Bridge,
  ) {}

  /** The seat screen for a format; resolves with what to start, or null if the player backs out. */
  open(format: Format, players: number, title: string): Promise<GameSetup | null> {
    return new Promise((resolve) => {
      const ov = h('div', 'overlay setup');
      // the screen lifts away (theme.css) before the game loads or the menu builds in again
      const close = (result: GameSetup | null) =>
        buildOut(ov, () => {
          ov.remove();
          resolve(result);
        }, 240);
      let count = players;
      let choices: SeatChoice[] = this.loadSeats(format, count);
      const names = this.loadNames();

      // 'full': the screen builds in (on arrival); 'seats': only the seats rise (the table size changed)
      const render = (anim: 'full' | 'seats' | 'none' = 'none') => {
        // your deck's art is prepared from now, not when the table loads
        this.prepareArt(choices[0], format);
        ov.replaceChildren();
        const head = h('div', 'setup-head');
        head.append(h('h2', '', title));
        if (format === 'commander' && players > 2) {
          // 3 or 4 at the table
          const seg = h('div', 'seg');
          for (const n of [3, 4]) {
            const b = h('button', n === count ? 'on' : '', `${n} players`);
            b.onclick = () => {
              count = n;
              choices = this.loadSeats(format, count);
              render('seats');
            };
            seg.append(b);
          }
          head.append(seg);
        }
        ov.append(head);

        const seats = h('div', 'seats');
        for (let i = 0; i < count; i++) {
          const row = h('div', 'seat-row');
          const badge = h('div', 'seat-badge', i === 0 ? 'Y' : (names[i - 1]?.trim()[0] ?? 'A').toUpperCase());
          badge.style.setProperty('--hue', String(SEAT_HUES[i % 4]));
          const who = h('div', 'seat-who');
          if (i === 0) {
            who.append(h('div', 'seat-name', 'You'));
          } else {
            // opponents can be renamed; the die picks another name
            const nameRow = h('div', 'seat-name-row');
            const input = h('input', 'seat-name-input');
            input.value = names[i - 1] ?? '';
            input.maxLength = 24;
            input.placeholder = `AI ${i}`;
            input.spellcheck = false;
            input.oninput = () => {
              names[i - 1] = input.value;
              badge.textContent = (input.value.trim()[0] ?? 'A').toUpperCase();
              this.saveNames(names);
            };
            const die = h('button', 'seat-reroll');
            die.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.6-3.7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M12.4 1.6v3.2H9.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
            die.title = 'Another name';
            die.setAttribute('aria-label', 'Another name');
            die.onclick = () => {
              names[i - 1] = randomNames(1, names)[0] ?? names[i - 1];
              input.value = names[i - 1];
              badge.textContent = (input.value.trim()[0] ?? 'A').toUpperCase();
              this.saveNames(names);
            };
            nameRow.append(input, die);
            who.append(nameRow);
          }
          // the role, and for an opponent its gameplan button beside it on the same line (keeps the rows short)
          const roleRow = h('div', 'seat-role-row');
          roleRow.append(h('div', 'seat-role', i === 0 ? 'Your deck' : 'Opponent'));
          who.append(roleRow);
          if (i > 0) {
            // a random seat's button first asks for a deck (a gameplan is written for one), then opens the plan
            const chooseDeck = async (): Promise<SeatChoice> => {
              const picked = await this.pick(format, choices[i]);
              if (picked === undefined) return null;
              choices[i] = picked;
              this.saveSeats(format, count, choices);
              return picked;
            };
            roleRow.append(this.gameplanButton(format, choices[i], chooseDeck, render));
          }
          const tile = this.choiceTile(choices[i], format);
          tile.classList.add('seat-deck');
          void this.bracketFor(choices[i], format).then((b) => bracketBadge(tile, b));
          tile.title = 'Choose a deck';
          tile.onclick = async () => {
            const picked = await this.pick(format, choices[i]);
            if (picked === undefined) return;
            choices[i] = picked;
            this.saveSeats(format, count, choices);
            render();
          };
          row.append(badge, who, tile);
          seats.append(row);
        }
        ov.append(seats);

        // the Claude API key gameplans need, reachable without opening a gameplan first
        const talkRow = tabletalkRow(tabletalkOn(), async (on) => {
          setTabletalk(on);
          // it talks through Claude: without a key there's nothing to say
          if (on && !claudeKey()) {
            await this.keyEditor();
            setTabletalk(!!claudeKey());
          }
          render();
        });
        // the game's options side by side, so the whole screen fits without scrolling: Tabletalk and the AI's skill
        // on the left, the battlefield on the right
        const skill = skillRow(aiSkill(), setAiSkill);
        const opts = h('div', 'setup-opts');
        const left = h('div', 'setup-opts-col');
        left.append(talkRow, skill);
        opts.append(left, environmentRow());
        ov.append(opts);

        const keyLine = h('div', 'setup-key');
        const keySet = !!claudeKey();
        keyLine.append(h('span', '', keySet ? 'Claude API key saved' : 'Tabletalk and opponents’ gameplans use Claude.'));
        const keyBtn = h('button', 'link-btn', keySet ? 'Change' : 'Add your API key…');
        keyBtn.onclick = async () => {
          await this.keyEditor();
          render();
        };
        keyLine.append(keyBtn);
        ov.append(keyLine);

        const actions = h('div', 'setup-actions');
        const back = h('button', 'sub-btn', 'Back');
        back.onclick = () => close(null);
        const start = h('button', 'main-btn wide glow', 'Start game');
        start.onclick = () => {
          const all = savedDecks();
          const decks = choices.slice(0, count).map((id, i): SeatDeckSpec | null => {
            const spec = this.specForChoice(id, all);
            // an opponent's gameplan rides along with its deck
            const plan = i > 0 ? gameplanFor(id) : '';
            return spec && plan ? { ...spec, gameplan: plan } : spec;
          });
          // blank or repeated names fall back to "AI n"
          const seatNames = ['You', ...names.slice(0, count - 1).map((n, i, a) => {
            const t = n.trim();
            return t && a.findIndex((x) => x.trim().toLowerCase() === t.toLowerCase()) === i && t.toLowerCase() !== 'you' ? t : `AI ${i + 1}`;
          })];
          close({ format, players: count, decks, names: seatNames, talk: tabletalkOn(), skill: aiSkill() });
        };
        actions.append(back, start);
        ov.append(actions);

        const rows = [...seats.children];
        if (anim === 'full') {
          // the title drops in, then the seats rise one after another (each badge popping as its row lands),
          // then the key line and the buttons
          buildIn([head.firstElementChild], 0);
          buildIn([head.querySelector('.seg')], 0.18);
          buildIn(rows, 0.24, 0.08);
          buildIn(rows.map((r) => r.querySelector('.seat-badge')), 0.42, 0.08);
          const after = 0.24 + rows.length * 0.08 + 0.06;
          buildIn([talkRow, skill, opts.lastElementChild, keyLine, actions], after, 0.07);
        } else if (anim === 'seats') {
          buildIn(rows, 0, 0.05);
        }
      };
      render('full');
      this.root.append(ov);
    });
  }

  // ---- for the online lobby ----

  /** The deck picker on its own: the deck picked (a seat choice, its spec and how to show it), or undefined. */
  async pickDeck(format: Format, current: string | null): Promise<{ choice: string | null; spec: SeatDeckSpec | null; info: LobbyDeckInfo | null } | undefined> {
    const picked = await this.pick(format, current);
    if (picked === undefined) return undefined;
    this.prepareArt(picked, format);
    return { choice: picked, spec: this.specForChoice(picked), info: this.infoForChoice(picked) };
  }

  /** How a seat choice looks on the lobby's seat list. */
  infoForChoice(choice: string | null): LobbyDeckInfo | null {
    if (!choice) return null;
    if (choice.startsWith(PRECON)) {
      const name = choice.slice(PRECON.length);
      const p = preconInfo(name);
      return { label: p?.commanders.length ? p.commanders.join(' & ') : splitPreconName(name).title, commanders: p?.commanders ?? [], colors: p?.colors ?? [], face: p?.face };
    }
    const d = savedDecks().find((x) => x.id === choice);
    return d ? { label: d.name, commanders: d.commanders, colors: d.colors, face: d.face } : null;
  }

  /** A deck tile for what a lobby seat says about its deck (null: a random precon). */
  lobbyDeckTile(info: LobbyDeckInfo | null, format: Format): HTMLElement {
    if (!info) return this.deckTile(undefined, format);
    const tile = h('button', 'deck-tile');
    const art = h('div', 'deck-art');
    setArt(art, info.face);
    const body = h('div', 'deck-body');
    body.append(h('div', 'deck-name', info.label || 'Custom deck'));
    const meta = h('div', 'deck-meta');
    meta.append(pips(info.colors ?? []), h('span', '', info.commanders?.length ? info.commanders.join(' & ') : format === 'commander' ? 'Commander deck' : 'Deck'));
    body.append(meta);
    tile.append(art, body);
    return tile;
  }

  /** The gameplan editor for a seat choice; resolves with the gameplan it leaves (empty if none). */
  async editGameplan(format: Format, choice: string): Promise<string> {
    const spec = this.specForChoice(choice);
    if (spec) await this.gameplanEditor(format, choice, spec);
    return gameplanFor(choice);
  }

  /** the saved deck whose art is being prepared (its id and when it was saved), so it's asked for once */
  private preparing = '';

  /**
   * Card Bling's 3D cards: a saved deck picked for your seat has its art prepared in the background from now (depth
   * and clean plates, kept for good), so the loading screen needn't hold for it. Precons aren't known until the game.
   */
  private prepareArt(choice: SeatChoice, format: Format): void {
    if (settings.cardStyle !== '3d' || !choice || choice.startsWith(PRECON)) return;
    const d = savedDecks().find((x) => x.id === choice);
    if (!d) return;
    const key = `${d.id}@${d.savedAt}`;
    if (key === this.preparing) return;
    this.preparing = key;
    void this.bridge.validateDeck(d.list, format, d.commanders).then((info) => {
      if (info.art && this.preparing === key) prepareAhead(info.art);
    });
  }

  private specForChoice(choice: SeatChoice, all = savedDecks()): SeatDeckSpec | null {
    if (choice?.startsWith(PRECON)) return { precon: choice.slice(PRECON.length) };
    const d = all.find((x) => x.id === choice);
    return d ? specFor(d) : null;
  }

  private choiceLabel(choice: SeatChoice): string {
    if (choice?.startsWith(PRECON)) {
      const name = choice.slice(PRECON.length);
      const info = preconInfo(name);
      return info?.commanders.length ? info.commanders.join(' & ') : splitPreconName(name).title;
    }
    return savedDecks().find((d) => d.id === choice)?.name ?? 'this deck';
  }

  /** The seat's "Gameplan" button: write how this opponent should pilot its deck. */
  private gameplanButton(format: Format, choice: SeatChoice, chooseDeck: () => Promise<SeatChoice>, rerender: () => void): HTMLElement {
    const plan = gameplanFor(choice);
    const btn = h('button', `gameplan-btn${plan ? ' set' : ''}`, plan ? '✦ Gameplan (beta)' : '+ Gameplan (beta)');
    btn.title = !choice ? 'Choose a deck for this seat, then write its gameplan' : plan ? `Gameplan: ${plan}` : 'Tell this opponent how to pilot its deck';
    btn.onclick = async () => {
      // a random precon can't have a plan: pick the deck first
      const seat = choice ?? (await chooseDeck());
      if (!seat) return rerender();
      const spec = this.specForChoice(seat);
      if (spec) await this.gameplanEditor(format, seat, spec);
      rerender();
    };
    return btn;
  }

  /** Set, change or remove the Claude API key (kept in this browser; the local rules engine uses it). */
  keyEditor(): Promise<void> {
    return new Promise((resolve) => {
      const modal = h('div', 'modal deck-modal');
      const box = h('div', 'modal-panel gameplan-panel');
      const close = () => {
        closeModal(modal);
        resolve();
      };
      box.append(
        h('div', 'modal-title', 'Claude API key'),
        h('div', 'modal-sub', 'Claude speaks for your opponents in Tabletalk (a request each time they talk, so it adds up over a long game), and turns their gameplans into AI settings (once per deck and gameplan; the result is saved). Usage is billed to your key. Create a key at console.anthropic.com → API Keys.'),
      );
      const input = h('input', 'paste-name');
      input.type = 'password';
      input.placeholder = 'sk-ant-…';
      input.value = claudeKey();
      input.autocomplete = 'off';
      input.spellcheck = false;
      const note = h('div', 'paste-note', 'Kept in this browser only, and sent only to the rules engine on this computer, which uses it to ask Claude.');
      const actions = h('div', 'modal-buttons');
      const remove = h('button', 'sub-btn', 'Remove');
      remove.hidden = !claudeKey();
      remove.onclick = () => {
        save(CLAUDE_KEY, '');
        close();
      };
      const cancel = h('button', 'sub-btn', 'Cancel');
      cancel.onclick = close;
      const ok = h('button', 'main-btn', 'Save');
      ok.onclick = () => {
        save(CLAUDE_KEY, input.value.trim());
        close();
      };
      input.onkeydown = (e) => {
        if (e.key === 'Enter') ok.click();
        if (e.key === 'Escape') close();
      };
      actions.append(remove, cancel, ok);
      box.append(input, note, actions);
      modal.append(box);
      modal.onclick = (e) => {
        if (e.target === modal) close();
      };
      this.root.append(modal);
      buildIn(box.children, 0.1, 0.05);
      input.focus();
    });
  }

  /**
   * The gameplan editor: the player writes how the AI should pilot this deck; the bridge has Claude turn it
   * into AI settings and shows back how the AI will read it.
   */
  private gameplanEditor(format: Format, choice: string, spec: SeatDeckSpec): Promise<void> {
    return new Promise((resolve) => {
      const modal = h('div', 'modal deck-modal');
      const box = h('div', 'modal-panel gameplan-panel');
      const close = () => {
        closeModal(modal);
        resolve();
      };
      box.append(
        h('div', 'modal-title', `Gameplan · ${this.choiceLabel(choice)}`),
        h('div', 'modal-sub', 'Tell this opponent how to pilot the deck, in your own words. Claude turns it into settings Forge’s AI follows: what to cast first, what to protect, what to sacrifice, which “you may” triggers to always take.'),
      );
      const area = h('textarea', 'paste-area gameplan-area');
      area.placeholder = 'e.g. Prioritize transforming Sephiroth as many times as possible to generate the maximum number of emblems: keep Sephiroth safe, make tokens and sacrifice them.';
      area.value = gameplanFor(choice);
      area.maxLength = 1500;

      // the API key: only asked for when the bridge has none (or the player wants to change it)
      const keyRow = h('div', 'gameplan-key');
      const keyInput = h('input', 'paste-name');
      keyInput.type = 'password';
      keyInput.placeholder = 'Claude API key (sk-ant-…)';
      keyInput.value = claudeKey();
      keyInput.autocomplete = 'off';
      keyInput.spellcheck = false;
      keyRow.append(keyInput, h('div', 'paste-note', 'Kept in this browser only. The rules engine on this computer uses it to ask Claude, once per deck and gameplan (a few cents); the result is saved, so games don’t wait on it.'));
      keyRow.hidden = !claudeKey();
      const keyLink = h('button', 'link-btn', keyRow.hidden ? 'Use my own API key…' : 'Hide API key');
      keyLink.onclick = () => {
        keyRow.hidden = !keyRow.hidden;
        keyLink.textContent = keyRow.hidden ? 'Use my own API key…' : 'Hide API key';
        if (!keyRow.hidden) keyInput.focus();
      };

      const result = h('div', 'gameplan-result');
      const actions = h('div', 'modal-buttons');
      const remove = h('button', 'sub-btn', 'Remove');
      remove.hidden = !gameplanFor(choice);
      remove.onclick = () => {
        setGameplan(choice, '');
        close();
      };
      const cancel = h('button', 'sub-btn', 'Cancel');
      cancel.onclick = close;
      const go = h('button', 'main-btn', 'Translate & save');
      actions.append(remove, cancel, go);
      box.append(area, keyLink, keyRow, result, actions);
      modal.append(box);
      modal.onclick = (e) => {
        if (e.target === modal && !go.disabled) close();
      };
      this.root.append(modal);
      buildIn(box.children, 0.1, 0.05);
      area.focus();

      let translated = '';
      go.onclick = async () => {
        const text = area.value.trim();
        if (!text) {
          setGameplan(choice, '');
          close();
          return;
        }
        // already translated and unchanged: this press is "Done"
        if (text === translated) {
          close();
          return;
        }
        const key = keyInput.value.trim();
        save(CLAUDE_KEY, key);
        go.disabled = true;
        area.disabled = true;
        result.replaceChildren(h('div', 'paste-checking', 'Claude is reading the deck and your plan… (up to a minute the first time)'));
        const info = await this.bridge.compileGameplan(spec, format, text, key || undefined);
        go.disabled = false;
        area.disabled = false;
        if (!info.ok) {
          result.replaceChildren(h('div', 'paste-bad', info.error ?? 'Couldn’t make the plan.'));
          if (info.noKey) {
            keyRow.hidden = false;
            keyLink.textContent = 'Hide API key';
            keyInput.focus();
          }
          // still keep the words: the game tries again when it starts
          setGameplan(choice, text);
          remove.hidden = false;
          go.textContent = 'Try again';
          return;
        }
        setGameplan(choice, text);
        translated = text;
        remove.hidden = false;
        this.showPlan(result, info);
        go.textContent = 'Done';
        area.oninput = () => (go.textContent = area.value.trim() === translated ? 'Done' : 'Translate & save');
      };
    });
  }

  /** How the AI will read a gameplan: Claude's summary, then what changed card by card. */
  private showPlan(el: HTMLElement, info: GameplanInfo): void {
    el.replaceChildren();
    el.append(h('div', 'gameplan-summary', info.summary || 'Plan made.'));
    const stance = { aggressive: 'Aggressive in combat', balanced: 'Balanced in combat', defensive: 'Defensive in combat' }[info.stance ?? 'balanced'];
    el.append(h('div', 'paste-note', `${stance}${info.tokensAreFodder ? ' · creature tokens are sacrifice fodder' : ''}`));
    const list = h('div', 'gameplan-cards');
    const cards = [...(info.cards ?? [])].sort((a, b) => Number(b.engine) - Number(a.engine) || Number(b.protect) - Number(a.protect) || b.castPriority - a.castPriority);
    for (const c of cards) {
      const row = h('div', 'gameplan-card');
      row.append(h('span', 'gameplan-name', c.name));
      const tags = h('span', 'gameplan-tags');
      const tag = (text: string, cls = '') => tags.append(h('span', `gameplan-tag ${cls}`, text));
      if (c.engine) tag('engine', 'engine');
      if (c.protect) tag('protect', 'protect');
      if (c.castPriority > 0) tag(`cast early +${c.castPriority}`);
      if (c.castPriority < 0) tag('hold back');
      if (c.castBeforeCombat) tag('before combat');
      if (c.value > 0) tag(`value +${c.value}`);
      if (c.value < 0) tag(`value ${c.value}`);
      if (c.sacrificeFodder > 0) tag('sacrifice fodder', 'fodder');
      if (c.discardFodder > 0) tag('discard first', 'fodder');
      row.append(tags);
      list.append(row);
    }
    el.append(list);
  }

  private loadSeats(format: Format, players: number): SeatChoice[] {
    const ids = new Set(savedDecks().filter((d) => d.format === format).map((d) => d.id));
    const stored = load<SeatChoice[]>(seatsKey(format, players), []);
    return Array.from({ length: players }, (_, i) => (stored[i] && (ids.has(stored[i]!) || stored[i]!.startsWith(PRECON)) ? stored[i] : null));
  }

  private loadNames(): string[] {
    const stored = load<string[]>(NAMES_KEY, []).filter((x) => typeof x === 'string');
    if (stored.length >= 3) return stored.slice(0, 3);
    const names = [...stored, ...randomNames(3 - stored.length, stored)];
    this.saveNames(names);
    return names;
  }

  private saveNames(names: string[]): void {
    save(NAMES_KEY, names);
  }

  /** The tile for a seat's current choice. */
  private choiceTile(choice: SeatChoice, format: Format): HTMLElement {
    if (choice?.startsWith(PRECON)) {
      const name = choice.slice(PRECON.length);
      return this.preconTile(preconInfo(name) ?? { name, commanders: [], colors: [] });
    }
    return this.deckTile(savedDecks().find((d) => d.id === choice), format);
  }

  private preconTile(p: PreconInfo): HTMLElement {
    const tile = h('button', 'deck-tile');
    const art = h('div', 'deck-art');
    setArt(art, p.face);
    const { title, tag } = splitPreconName(p.name);
    const body = h('div', 'deck-body');
    body.append(h('div', 'deck-name', p.commanders.length ? p.commanders.join(' & ') : title));
    const meta = h('div', 'deck-meta');
    meta.append(pips(p.colors), h('span', '', p.commanders.length ? `${title}${tag ? ' · ' + tag : ''}` : tag || 'Precon'));
    body.append(meta);
    tile.append(art, body);
    return tile;
  }

  private saveSeats(format: Format, players: number, choices: SeatChoice[]): void {
    save(seatsKey(format, players), choices);
  }

  private deckTile(deck: SavedDeck | undefined, format: Format): HTMLElement {
    const tile = h('button', 'deck-tile');
    const art = h('div', 'deck-art');
    const body = h('div', 'deck-body');
    if (deck) {
      setArt(art, deck.face);
      body.append(h('div', 'deck-name', deck.name));
      const meta = h('div', 'deck-meta');
      meta.append(pips(deck.colors), h('span', '', deck.commanders.length ? deck.commanders.join(' & ') : `${deck.count} cards`));
      body.append(meta);
    } else {
      art.classList.add('random');
      art.textContent = '?';
      body.append(h('div', 'deck-name', 'Random precon'), h('div', 'deck-meta', format === 'commander' ? 'A Forge commander precon' : 'A Forge preconstructed deck'));
    }
    tile.append(art, body);
    return tile;
  }

  /** A saved deck's bracket, asked of the engine the first time. */
  private deckBracket(d: SavedDeck): Promise<BracketTag | null> {
    const job = bracketQueue.then(async () => {
      const key = bracketKey(d);
      if (!deckBrackets.has(key)) deckBrackets.set(key, (await this.bridge.validateDeck(d.list, d.format, d.commanders)).bracket ?? null);
      return deckBrackets.get(key)!;
    });
    bracketQueue = job.catch(() => {});
    return job;
  }

  /** The bracket of what a seat holds (none for a random precon, or outside Commander). */
  private async bracketFor(choice: SeatChoice, format: Format): Promise<BracketTag | null | undefined> {
    if (format !== 'commander' || !choice) return null;
    if (choice.startsWith(PRECON)) {
      const name = choice.slice(PRECON.length);
      const known = preconInfo(name)?.bracket;
      if (known) return known;
      // a precon remembered before precons had brackets: look it up again
      const p = (await this.bridge.listPrecons(format)).find((x) => x.name === name);
      if (p) rememberPrecon(p);
      return p?.bracket;
    }
    const d = savedDecks().find((x) => x.id === choice);
    return d && this.deckBracket(d);
  }

  /** Deck picker for one seat: undefined = cancelled, null = random precon, else a saved deck id. */
  private pick(format: Format, current: SeatChoice): Promise<SeatChoice | undefined> {
    return new Promise((resolve) => {
      const commander = format === 'commander';
      const modal = h('div', 'modal deck-modal');
      const box = h('div', 'modal-panel deck-picker');
      let closed = false;
      const done = (v: SeatChoice | undefined) => {
        closed = true;
        closeModal(modal);
        resolve(v);
      };
      modal.onclick = (e) => {
        if (e.target === modal) done(undefined);
      };
      // another screen over the picker: it steps out of sight, and back if that one is cancelled
      const behind = async <T>(open: () => Promise<T>): Promise<T> => {
        modal.style.visibility = 'hidden';
        const result = await open();
        modal.style.visibility = '';
        return result;
      };

      // ---- the other ways to a deck, apart from the saved ones ----
      const tools = h('div', 'picker-tools');
      const tool = (icon: string, label: string, onClick: () => void) => {
        const b = h('button', 'picker-tool');
        b.append(h('span', 'pt-icon', icon), h('span', '', label));
        b.onclick = onClick;
        tools.append(b);
        return b;
      };
      const random = tool('?', 'Random precon', () => done(null));
      random.classList.toggle('current', current === null);
      tool('♛', commander ? 'Commander precons…' : 'Precons…', async () => {
        const p = await behind(() => this.browsePrecons(format));
        if (!p) return;
        rememberPrecon(p);
        done(PRECON + p.name);
      });
      if (commander) {
        tool('⚄', 'Random from EDHREC…', async () => {
          const saved = await behind(() => this.pullEdhrec());
          if (saved) done(saved.id);
        });
      }
      tool('+', 'Paste a list…', async () => {
        const saved = await this.paste(format);
        if (saved) done(saved.id);
      });

      // ---- the saved decks, filtered by bracket and a page at a time ----
      const filters = h('div', 'seg picker-filter');
      const grid = h('div', 'deck-grid');
      const pager = h('div', 'picker-pager');
      let filter = 0; // a bracket level from LEVELS; 0 = all
      let page = -1; // -1: the page with the seat's current deck
      let checking = false;

      /** every deck to list: the seat's precon (if it has one), then the saved decks */
      const entries = () => {
        const list: { id: string; bracket: BracketTag | null | undefined; make: () => HTMLElement }[] = [];
        if (current?.startsWith(PRECON)) {
          const id = current;
          const bracket = preconInfo(id.slice(PRECON.length))?.bracket;
          list.push({
            id,
            bracket,
            make: () => {
              const tile = this.choiceTile(id, format);
              tile.onclick = () => done(id);
              bracketBadge(tile, bracket);
              tile.classList.add('current');
              return tile;
            },
          });
        }
        for (const d of savedDecks().filter((x) => x.format === format)) {
          const bracket = deckBrackets.get(bracketKey(d));
          list.push({
            id: d.id,
            bracket,
            make: () => {
              const wrap = h('div', 'deck-cell');
              const tile = this.deckTile(d, format);
              tile.classList.toggle('current', current === d.id);
              tile.onclick = () => done(d.id);
              bracketBadge(tile, bracket);
              const edit = h('button', 'deck-x', '✎');
              edit.title = 'Edit list';
              edit.onclick = async (e) => {
                e.stopPropagation();
                const saved = await this.paste(format, d);
                if (saved) done(saved.id);
              };
              const del = h('button', 'deck-x del', '×');
              del.title = 'Delete deck';
              del.onclick = async (e) => {
                e.stopPropagation();
                if (!(await askYes(this.root, `Delete “${d.name}”?`, 'The saved list is removed from this device.', 'Delete'))) return;
                deleteDeck(d.id);
                if (current === d.id) current = null;
                random.classList.toggle('current', current === null);
                update();
              };
              wrap.append(tile, edit, del);
              return wrap;
            },
          });
        }
        return list;
      };

      const update = () => {
        const all = entries();
        if (commander) {
          filters.replaceChildren();
          for (const f of [{ level: 0, label: 'All' }, ...LEVELS]) {
            const n = f.level ? all.filter((x) => x.bracket && levelOf(x.bracket) === f.level).length : all.length;
            const b = h('button', filter === f.level ? 'on' : '', f.label);
            b.append(h('small', '', String(n)));
            b.disabled = f.level !== 0 && n === 0 && filter !== f.level;
            b.setAttribute('aria-pressed', String(filter === f.level));
            b.onclick = () => {
              filter = f.level;
              page = 0;
              update();
            };
            filters.append(b);
          }
        }
        const hits = filter ? all.filter((x) => x.bracket && levelOf(x.bracket) === filter) : all;
        const pages = Math.max(1, Math.ceil(hits.length / PAGE));
        if (page < 0) page = Math.floor(Math.max(0, hits.findIndex((x) => x.id === current)) / PAGE);
        page = Math.min(page, pages - 1);
        grid.replaceChildren(...hits.slice(page * PAGE, (page + 1) * PAGE).map((x) => x.make()));
        if (!hits.length) {
          grid.append(h('div', 'paste-note picker-empty', checking ? 'Checking brackets…' : filter ? 'No saved deck in that bracket.' : 'No saved decks yet: paste a list, or pick a precon.'));
        }
        // a short last page keeps the dialog's height, so the pager doesn't move under the pointer
        for (let i = grid.children.length; pages > 1 && i < PAGE; i++) {
          const blank = h('div', 'deck-tile blank');
          blank.append(h('div', 'deck-art'));
          grid.append(blank);
        }
        pager.hidden = pages === 1;
        const turn = (label: string, to: number) => {
          const b = h('button', 'sub-btn', label);
          b.disabled = to < 0 || to >= pages;
          b.onclick = () => {
            page = to;
            update();
          };
          return b;
        };
        pager.replaceChildren(turn('‹ Previous', page - 1), h('span', '', `Page ${page + 1} of ${pages}`), turn('Next ›', page + 1));
      };

      // brackets not yet worked out this run are asked for, one deck at a time
      const checkBrackets = async () => {
        const unknown = savedDecks().filter((d) => d.format === format && !deckBrackets.has(bracketKey(d)));
        if (!commander || !unknown.length) return;
        checking = true;
        for (const d of unknown) {
          if (closed) return;
          await this.deckBracket(d);
        }
        checking = false;
        if (!closed) {
          page = filter ? page : -1;
          update();
        }
      };

      const actions = h('div', 'modal-buttons');
      const cancel = h('button', 'sub-btn', 'Cancel');
      cancel.onclick = () => done(undefined);
      actions.append(cancel);

      box.append(h('div', 'modal-title', 'Choose a deck'), tools);
      if (commander) box.append(filters);
      box.append(grid, pager, actions);
      update();
      // the decks deal in one after another on arrival (not on a page turn or a filter)
      buildIn([box.firstElementChild, tools, commander ? filters : null, ...grid.children, pager, actions], 0.1, 0.03);
      modal.append(box);
      this.root.append(modal);
      void checkBrackets();
    });
  }

  /** Forge's precons, searchable by deck name or commander. Resolves with the one picked, or null. */
  private browsePrecons(format: Format): Promise<PreconInfo | null> {
    return new Promise((resolve) => {
      const modal = h('div', 'modal deck-modal');
      const box = h('div', 'modal-panel deck-picker precon-browser');
      const done = (v: PreconInfo | null) => {
        closeModal(modal);
        resolve(v);
      };
      modal.onclick = (e) => {
        if (e.target === modal) done(null);
      };
      box.append(h('div', 'modal-title', format === 'commander' ? 'Choose a commander' : 'Choose a precon'));
      const search = h('input', 'paste-name precon-search');
      search.placeholder = format === 'commander' ? 'Search by commander, deck or colour (e.g. "BG", "dragons")' : 'Search decks';
      search.spellcheck = false;
      const grid = h('div', 'deck-grid');
      grid.append(h('div', 'paste-checking', 'Loading precons…'));
      const actions = h('div', 'modal-buttons');
      const cancel = h('button', 'sub-btn', 'Cancel');
      cancel.onclick = () => done(null);
      actions.append(cancel);
      box.append(search, grid, actions);
      modal.append(box);
      this.root.append(modal);
      buildIn(box.children, 0.1, 0.05);
      setTimeout(() => search.focus(), 30);

      let all: PreconInfo[] = [];
      // the first page of precons deals in when the list arrives; searching then filters without fanfare
      let dealt = false;
      const show = () => {
        const q = search.value.trim().toLowerCase();
        const colorQuery = /^[wubrg]{1,5}$/i.test(q) ? q.toUpperCase().split('').sort().join('') : null;
        const hits = all.filter((p) => {
          if (!q) return true;
          if (colorQuery && [...p.colors].sort().join('') === colorQuery) return true;
          return p.name.toLowerCase().includes(q) || p.commanders.some((c) => c.toLowerCase().includes(q));
        });
        grid.replaceChildren();
        // tiles load their art as they're built, so long lists are built a page at a time
        const page = (from: number) => {
          for (const p of hits.slice(from, from + 40)) {
            const tile = this.preconTile(p);
            tile.onclick = () => done(p);
            bracketBadge(tile, p.bracket);
            grid.append(tile);
          }
          if (hits.length > from + 40) {
            const more = h('button', 'sub-btn wide precon-more', `Show more (${hits.length - from - 40})`);
            more.onclick = () => {
              more.remove();
              page(from + 40);
            };
            grid.append(more);
          }
        };
        if (hits.length === 0) grid.append(h('div', 'paste-note', 'No precon matches that.'));
        else page(0);
        if (!dealt) {
          dealt = true;
          buildIn(grid.children, 0, 0.03, 16);
        }
      };
      let timer = 0;
      search.oninput = () => {
        clearTimeout(timer);
        timer = window.setTimeout(show, 150);
      };
      void this.bridge.listPrecons(format).then((decks) => {
        all = [...decks].sort((a, b) => (a.commanders[0] ?? a.name).localeCompare(b.commanders[0] ?? b.name));
        if (all.length === 0) {
          grid.replaceChildren(h('div', 'paste-bad', 'The rules engine did not send its precon list.'));
          return;
        }
        show();
      });
    });
  }

  /**
   * A random top-500 commander's average deck from EDHREC, for a bracket; pulled again as often as you like.
   * Nothing is saved until it's taken. Resolves with the saved deck, or null.
   */
  private pullEdhrec(): Promise<SavedDeck | null> {
    return new Promise((resolve) => {
      const modal = h('div', 'modal deck-modal');
      const box = h('div', 'modal-panel deck-paste edhrec-panel');
      let seq = 0;
      const done = (v: SavedDeck | null) => {
        seq++;
        closeModal(modal);
        resolve(v);
      };
      modal.onclick = (e) => {
        if (e.target === modal) done(null);
      };
      const stored = load<number>(BRACKET_KEY, 0);
      let bracket: Bracket = BRACKETS.find((b) => b.n === stored)?.n ?? 0;

      box.append(
        h('div', 'modal-title', 'Random deck from EDHREC'),
        h('div', 'modal-sub', 'One of the 500 most played commanders, with the average of the decks people build around it.'),
      );
      const seg = h('div', 'seg edhrec-brackets');
      seg.setAttribute('role', 'group');
      seg.setAttribute('aria-label', 'Bracket');
      const result = h('div', 'edhrec-result');
      result.setAttribute('aria-live', 'polite');
      const actions = h('div', 'modal-buttons');
      const cancel = h('button', 'sub-btn', 'Cancel');
      cancel.onclick = () => done(null);
      const again = h('button', 'sub-btn', 'Try again');
      const use = h('button', 'main-btn', 'Use this deck');
      actions.append(cancel, again, use);
      box.append(seg, result, actions);

      let found: { deck: EdhrecDeck; info: DeckInfo } | null = null;
      const seen = new Set<string>();

      const pull = async () => {
        const mine = ++seq;
        found = null;
        use.disabled = true;
        again.disabled = true;
        result.replaceChildren(h('div', 'paste-checking', 'Pulling a deck…'));
        let problem = 'No deck turned up for that bracket. Try again, or try another bracket.';
        try {
          for (let tries = 0; tries < 5; tries++) {
            let deck = await randomDeck(bracket, seen);
            // been through a great many: start over
            if (!deck && seen.size > 50) {
              seen.clear();
              deck = await randomDeck(bracket, seen);
            }
            if (mine !== seq) return;
            if (!deck) break;
            const info = await this.bridge.validateDeck(deck.list, 'commander');
            if (mine !== seq) return;
            // a commander the engine doesn't have (a very new card): pull another
            if (!info.ok || info.needsCommander || !info.commanders?.length) {
              if (/did not answer/.test(info.problem ?? '')) {
                problem = 'The rules engine did not answer. Try again.';
                break;
              }
              continue;
            }
            found = { deck, info };
            break;
          }
        } catch (e) {
          if (mine !== seq) return;
          if (!(e instanceof EdhrecDown)) console.error(e);
          problem = 'Couldn’t reach EDHREC. Check your connection and try again.';
        }
        again.disabled = false;
        use.disabled = !found;
        if (found) this.showPull(result, found.deck, found.info);
        else result.replaceChildren(h('div', 'paste-bad', problem));
      };

      const paintBrackets = () => {
        for (const [i, b] of [...seg.children].entries()) {
          b.classList.toggle('on', BRACKETS[i].n === bracket);
          b.setAttribute('aria-pressed', String(BRACKETS[i].n === bracket));
        }
      };
      for (const b of BRACKETS) {
        const btn = h('button', '', b.n ? String(b.n) : 'Any');
        btn.append(h('span', 'br-name', b.n ? ` · ${b.name}` : ' bracket'));
        btn.title = b.n ? `Bracket ${b.n} · ${b.name}` : 'Any bracket';
        btn.onclick = () => {
          if (bracket === b.n) return;
          bracket = b.n;
          save(BRACKET_KEY, bracket);
          seen.clear();
          paintBrackets();
          void pull();
        };
        seg.append(btn);
      }
      paintBrackets();
      again.onclick = () => void pull();
      use.onclick = () => {
        if (!found) return;
        const { deck, info } = found;
        const label = deck.bracket ? BRACKETS[deck.bracket].name : 'Average';
        // the same pull taken twice is one deck (a list edited since is left as it is)
        const same = savedDecks().find((d) => d.format === 'commander' && d.list === deck.list);
        const saved: SavedDeck = {
          id: same?.id ?? `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
          name: same?.name ?? `${info.commanders!.join(' & ')} · ${label}`,
          list: deck.list,
          format: 'commander',
          commanders: info.commanders!,
          colors: info.colors ?? [],
          count: info.count ?? 0,
          face: info.face,
          savedAt: Date.now(),
        };
        storeDeck(saved);
        done(saved);
      };
      modal.append(box);
      this.root.append(modal);
      buildIn(box.children, 0.1, 0.05);
      void pull();
    });
  }

  /** What came of a pull: the deck, where it comes from, and its cards. */
  private showPull(el: HTMLElement, deck: EdhrecDeck, info: DeckInfo): void {
    // (a pair of commanders is no news here: the engine's note about it is for pasted lists)
    this.showReport(el, { ...info, warnings: info.warnings.filter((w) => !/potential Commander/i.test(w)) }, 'commander');
    const b = deck.bracket ? `bracket ${deck.bracket} (${BRACKETS[deck.bracket].name})` : 'all brackets';
    const source = h('div', 'paste-note', `No. ${deck.commander.rank} on EDHREC · average of ${deck.sample.toLocaleString()} decks, ${b} · `);
    const link = h('a', 'edhrec-link', 'See it on EDHREC');
    link.href = deck.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    source.append(link);
    const cards = h('details', 'edhrec-cards');
    cards.append(h('summary', '', 'Decklist'));
    const list = h('div', 'edhrec-list');
    for (const line of deck.list.split('\nDeck\n')[1].split('\n')) list.append(h('div', '', line));
    cards.append(list);
    el.append(source, cards);
  }

  /** Paste (or edit) a list; the engine reads it as you type. Resolves with the saved deck. */
  private paste(format: Format, existing?: SavedDeck): Promise<SavedDeck | null> {
    return new Promise((resolve) => {
      const modal = h('div', 'modal deck-modal');
      const box = h('div', 'modal-panel deck-paste');
      const done = (v: SavedDeck | null) => {
        closeModal(modal);
        resolve(v);
      };
      box.append(h('div', 'modal-title', existing ? 'Edit deck' : 'Paste a deck list'));
      const hint = h('div', 'paste-hint');
      hint.innerHTML =
        format === 'commander'
          ? 'In Moxfield: <b>More → Export → Copy for MTGA</b> (or plain text). The commander is read from a “Commander” section, or from a single card set apart at the end.'
          : 'In Moxfield: <b>More → Export → Copy for MTGA</b> (or plain text). One card per line, e.g. <code>4 Lightning Bolt (2X2) 117</code>.';
      const name = h('input', 'paste-name');
      name.placeholder = 'Deck name (optional)';
      name.value = existing?.name ?? '';
      let nameTouched = !!existing;
      name.oninput = () => (nameTouched = true);
      const area = h('textarea', 'paste-area');
      area.placeholder = format === 'commander' ? 'Commander\n1 Atraxa, Praetors\' Voice (C16) 28\n\nDeck\n1 Sol Ring (C21) 263\n…' : '4 Lightning Bolt\n4 Goblin Guide\n…\n20 Mountain';
      area.value = existing?.list ?? '';
      area.spellcheck = false;
      const report = h('div', 'paste-report');
      const cmdPick = h('div', 'cmd-pick');
      const actions = h('div', 'modal-buttons');
      const cancel = h('button', 'sub-btn', 'Cancel');
      cancel.onclick = () => done(null);
      const ok = h('button', 'main-btn', existing ? 'Save' : 'Save deck');
      ok.disabled = true;
      actions.append(cancel, ok);
      box.append(hint, name, area, cmdPick, report, actions);
      modal.append(box);
      this.root.append(modal);
      buildIn(box.children, 0.1, 0.05);
      area.focus();

      let info: DeckInfo | null = null;
      let chosen: string[] = existing?.commanders ?? [];
      let seq = 0;
      let timer = 0;
      const check = async () => {
        const list = area.value.trim();
        if (!list) {
          info = null;
          report.replaceChildren();
          cmdPick.replaceChildren();
          ok.disabled = true;
          return;
        }
        const mine = ++seq;
        report.replaceChildren(h('div', 'paste-checking', 'Reading list…'));
        const res = await this.bridge.validateDeck(list, format, chosen);
        if (mine !== seq) return;
        info = res;
        this.showReport(report, res, format);
        this.showCommanderPick(cmdPick, res, chosen, (picked) => {
          chosen = picked;
          void check();
        });
        if (res.ok && !nameTouched) name.value = res.commanders?.length ? res.commanders.join(' & ') : '';
        ok.disabled = !res.ok || (format === 'commander' && res.needsCommander);
      };
      area.oninput = () => {
        clearTimeout(timer);
        timer = window.setTimeout(check, 450);
      };
      if (existing) void check();

      ok.onclick = () => {
        if (!info?.ok) return;
        const deck: SavedDeck = {
          id: existing?.id ?? `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
          name: name.value.trim() || info.commanders?.join(' & ') || info.face?.name || 'Custom deck',
          list: area.value.trim(),
          format,
          commanders: info.commanders ?? [],
          colors: info.colors ?? [],
          count: info.count ?? 0,
          face: info.face,
          savedAt: Date.now(),
        };
        storeDeck(deck);
        if (info.bracket) deckBrackets.set(bracketKey(deck), info.bracket);
        done(deck);
      };
    });
  }

  private showReport(el: HTMLElement, info: DeckInfo, format: Format): void {
    el.replaceChildren();
    if (!info.ok) {
      el.append(h('div', 'paste-bad', info.problem ?? 'No cards recognised in that list.'));
      return;
    }
    const sum = h('div', 'paste-summary');
    const art = h('div', 'deck-art');
    setArt(art, info.face);
    const body = h('div', 'deck-body');
    const total = (info.count ?? 0) + (info.commanders?.length ?? 0);
    body.append(
      h('div', 'deck-name', info.commanders?.length ? `Commander: ${info.commanders.join(' & ')}` : `${info.count} cards`),
      h('div', 'deck-meta', format === 'commander' ? `${total} cards including commander` : `${info.count} cards in the main deck`),
    );
    body.append(pips(info.colors ?? []));
    sum.append(art, body);
    el.append(sum);
    if (info.unknown.length) {
      el.append(h('div', 'paste-warn', `Not recognised (left out): ${info.unknown.map((u) => u.replace(/^\d+x?\s+/, '')).join(', ')}`));
    }
    for (const w of info.warnings.filter((w) => !/moved from/i.test(w))) el.append(h('div', 'paste-note', w));
    if (info.problem) el.append(h('div', 'paste-note', `Not format-legal (${info.problem}), but it can still be played.`));
    if (info.bracket) el.append(bracketReport(info.bracket));
  }

  private showCommanderPick(el: HTMLElement, info: DeckInfo, chosen: string[], onPick: (names: string[]) => void): void {
    el.replaceChildren();
    const options = [...new Set([...(info.commanders ?? []), ...info.candidates])];
    if (!info.ok || options.length === 0 || (!info.needsCommander && chosen.length === 0 && options.length <= (info.commanders?.length ?? 0))) return;
    el.append(h('span', '', info.needsCommander ? 'Which card is the commander?' : 'Commander:'));
    const sel = h('select');
    sel.append(new Option(info.needsCommander ? 'Choose…' : '—', ''));
    for (const o of options) sel.append(new Option(o, o));
    sel.value = info.commanders?.[0] ?? '';
    const sel2 = h('select');
    sel2.append(new Option('No partner', ''));
    for (const o of options) sel2.append(new Option(o, o));
    sel2.value = info.commanders?.[1] ?? '';
    const fire = () => onPick([sel.value, sel2.value].filter((v, i, a) => v && a.indexOf(v) === i));
    sel.onchange = fire;
    sel2.onchange = fire;
    el.append(sel);
    if (sel.value) el.append(sel2);
  }
}

/**
 * A Commander deck's bracket on the paste screen: the tag the table will see by your name, and the cards that put
 * the deck there (Game Changers, permanent fast mana, two-card combos, mass land denial, extra turns).
 */
function bracketReport(b: BracketInfo): HTMLElement {
  const el = h('div', `bracket-report lvl-${b.level}`);
  const head = h('div', 'bracket-head');
  const title = h('div', 'bracket-title');
  title.append(h('b', '', b.level <= 2 ? 'Bracket 1 or 2' : `Bracket ${b.level} · ${b.name}`), h('small', '', `Commander Brackets of ${b.rules}`));
  head.append(h('span', 'bracket-chip', b.label), title);
  el.append(head);
  const raising = b.reasons.filter((r) => r.bracket > 0).sort((x, y) => y.bracket - x.bracket);
  const list = h('div', 'bracket-reasons');
  for (const r of [...raising, ...b.reasons.filter((r) => r.bracket === 0)]) {
    const row = h('div', `bracket-reason${r.bracket === 0 ? ' neutral' : ''}`);
    const top = h('div', 'br-top');
    top.append(h('span', 'br-title', r.title));
    if (r.bracket > 0) top.append(h('span', 'br-needs', `B${r.bracket}+`));
    const cards = h('div', 'br-cards');
    for (const c of r.cards) cards.append(h('span', 'br-card', c));
    row.append(top, h('div', 'br-why', r.why), cards);
    list.append(row);
  }
  if (!raising.length) {
    list.append(h('div', 'br-why',
      'No Game Changers, two-card combos or mass land denial, and no more than one extra-turn card. Brackets 1 (Exhibition) and 2 (Battlecruiser) allow the same cards: which it is comes down to what the deck sets out to do.'));
  }
  el.append(list);
  return el;
}
