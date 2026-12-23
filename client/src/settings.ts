// Performance settings, kept on this device. The renderer reads them every frame or subscribes to changes,
// so a choice in the Settings dialog takes effect at once.

import { isHandheld } from './phone';

/** auto: 60 fps while anything moves, 30 when the table is still; max: every display refresh (120 Hz on ProMotion) */
export type FrameRate = 'auto' | '30' | '60' | 'max';
/** spell and combat effects, sparks and the floor's rising embers */
export type ParticleLevel = 'full' | 'reduced' | 'off';
/** the battlefield floor's detail (its noise layers, the grass and flowers) */
export type FloorDetail = 'high' | 'low';
/** the 3D table's pixels per point on high-density (Retina) screens. high: up to 2; standard: 1 (hand, stack and command cards stay at 2) */
export type Resolution = 'high' | 'standard';
/** the least time (seconds) a spell or ability stays on the Stack before the table shows it resolving */
export type StackHold = '0' | '1' | '2' | '3';

export type OnOff = 'on' | 'off';
/** Card Bling: Scryfall's printed images, or the cards rebuilt in 3D from their data (rebuilt/) */
export type CardStyle = 'print' | '3d';
/** the rebuilt cards' finish (and the sleeve that goes with it) */
export type CardFinish = 'none' | 'rainbow' | 'gold' | 'ghost' | 'aurora' | 'diamond' | 'molten';
/** the 3D cards' frame: bordered (the printed frame, the art popping out of its window); borderless (the art under the
 *  whole card, the bars and text box as frosted glass); full art (no frame at all, pale words on the picture) */
export type CardFrame = 'bordered' | 'borderless' | 'fullart';
/** where a bordered card's finish goes: the whole card, or its frame alone */
export type CardFinishOn = 'card' | 'frame';
/** the battlefield's surroundings (scene/environments.ts) */
export type Environment = 'ritual' | 'selesnya' | 'shoals' | 'orzhov' | 'boros';
/** the interface's size relative to Auto (which fits it to the window), in percent (uiScale.ts) */
export type UiSize = '80' | '90' | '100' | '115' | '130' | '150';
export const UI_SIZES: readonly UiSize[] = ['80', '90', '100', '115', '130', '150'];

export interface Settings {
  environment: Environment;
  frameRate: FrameRate;
  particles: ParticleLevel;
  floorDetail: FloorDetail;
  resolution: Resolution;
  stackHold: StackHold;
  /** pass priority for you when what resolves next is your own */
  autoPassOwn: OnOff;
  /** put your triggers, and competing replacement effects, in the order the engine offers them */
  autoTriggers: OnOff;
  autoReplacements: OnOff;
  /** divide combat damage for you: lethal to each blocker in turn */
  autoDamage: OnOff;
  /** ask before a choice that's probably a mistake */
  warnings: OnOff;
  /** ask before paying the costs of an ability you activate yourself (a fetchland's life and sacrifice) */
  confirmCosts: OnOff;
  /** clicking a stack of creatures while declaring attackers asks how many of them attack */
  attackCount: OnOff;
  /** remembered answers: "always pass on this ability", "always yes / no to this trigger" */
  autoDecisions: OnOff;
  /** how long a newly remembered answer lasts */
  autoDecisionScope: AutoDecisionScope;
  uiSize: UiSize;
  cardStyle: CardStyle;
  cardFinish: CardFinish;
  cardFrame: CardFrame;
  cardFinishOn: CardFinishOn;
}

export type AutoDecisionScope = 'game' | 'session' | 'always';

export const DEFAULT_SETTINGS: Settings = { environment: 'ritual', frameRate: 'auto', particles: 'full', floorDetail: 'high', resolution: 'high', stackHold: '0', autoPassOwn: 'off', autoTriggers: 'off', autoReplacements: 'off', autoDamage: 'off', warnings: 'on', confirmCosts: 'off', attackCount: 'on', autoDecisions: 'on', autoDecisionScope: 'session', uiSize: '100', cardStyle: 'print', cardFinish: 'rainbow', cardFrame: 'bordered', cardFinishOn: 'card' };

const STORE_KEY = 'mtgclownfish.settings';
const CHOICES: { [K in keyof Settings]: readonly Settings[K][] } = {
  environment: ['ritual', 'selesnya', 'shoals', 'orzhov', 'boros'],
  frameRate: ['auto', '30', '60', 'max'],
  particles: ['full', 'reduced', 'off'],
  floorDetail: ['high', 'low'],
  resolution: ['high', 'standard'],
  stackHold: ['0', '1', '2', '3'],
  autoPassOwn: ['off', 'on'],
  autoTriggers: ['off', 'on'],
  autoReplacements: ['off', 'on'],
  autoDamage: ['off', 'on'],
  warnings: ['off', 'on'],
  confirmCosts: ['off', 'on'],
  autoDecisions: ['off', 'on'],
  autoDecisionScope: ['game', 'session', 'always'],
  attackCount: ['off', 'on'],
  uiSize: UI_SIZES,
  cardStyle: ['print', '3d'],
  cardFinish: ['none', 'rainbow', 'gold', 'ghost', 'aurora', 'diamond', 'molten'],
  cardFrame: ['bordered', 'borderless', 'fullart'],
  cardFinishOn: ['card', 'frame'],
};

/** what a phone or tablet starts with (its owner can turn any of it back up): less for the GPU to draw, so less heat and battery */
const HANDHELD_DEFAULTS: Partial<Settings> = { particles: 'reduced', floorDetail: 'low', resolution: 'standard' };

function load(): Settings {
  const s: Settings = { ...DEFAULT_SETTINGS, ...(isHandheld ? HANDHELD_DEFAULTS : {}) };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as Partial<Record<keyof Settings, unknown>>;
    // the Meadow became the Selesnya enclave: whoever chose it gets the forest that replaced it
    if (saved.environment === 'meadow') saved.environment = 'selesnya';
    for (const key of Object.keys(CHOICES) as (keyof Settings)[]) {
      const v = saved[key];
      if ((CHOICES[key] as readonly unknown[]).includes(v)) (s as Record<keyof Settings, unknown>)[key] = v;
    }
  } catch {
    /* storage unavailable: defaults */
  }
  return s;
}

const current: Settings = load();
const listeners = new Set<(s: Readonly<Settings>) => void>();

export const settings: Readonly<Settings> = current;

export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]): void {
  if (current[key] === value) return;
  current[key] = value;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(current));
  } catch {
    /* not saved: it still applies for this session */
  }
  for (const fn of listeners) fn(current);
}

/** Calls fn now and on every change; returns an unsubscribe. */
export function onSettings(fn: (s: Readonly<Settings>) => void): () => void {
  listeners.add(fn);
  fn(current);
  return () => listeners.delete(fn);
}

/** Whether a particle emission should happen under the current setting: reduced keeps every other one. */
let reduceTick = 0;
export function particleAllowed(): boolean {
  if (current.particles === 'full') return true;
  if (current.particles === 'off') return false;
  return (reduceTick++ & 1) === 0;
}
