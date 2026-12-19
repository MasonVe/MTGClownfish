/**
 * The interface's endless animations (the turn ring, the crown, a pickable player's glow) stepped with the table's own
 * frames. Left to the browser, any one of them has the whole window put together again at the display's refresh rate
 * (120 times a second on a ProMotion Mac) for as long as it runs, even while the table draws 30. Their CSS leaves them
 * paused; this moves them on each time the table is drawn, so they cost no frames of their own.
 */
const AMBIENT = new Set(['turn-ring', 'crown-bob', 'torch-flicker', 'glow-breathe', 'foil-sweep']);
/** how often newly shown ones are looked for (ms) */
const LOOK_EVERY = 250;

let running: Animation[] = [];
let lookAt = 0;

export function stepAmbient(dt: number): void {
  const now = performance.now();
  if (now >= lookAt) {
    lookAt = now + LOOK_EVERY;
    running = document.getAnimations().filter((a) => a.playState === 'paused' && AMBIENT.has((a as CSSAnimation).animationName));
  }
  for (const a of running) a.currentTime = Number(a.currentTime ?? 0) + dt * 1000;
}
