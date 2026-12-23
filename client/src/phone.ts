// Phones, foldables and tablets. The HUD is laid out in CSS pixels for a desktop window. A phone held sideways is only
// about 900×400 of them and an unfolded foldable about 830×690, so the page is laid out on a larger canvas there and the
// browser scales it down to the screen. That keeps the pointer, element rectangles and the 3D camera in one coordinate
// space (as uiScale.ts does for the desktop app). Imported for its effect, before anything measures the window.

/** the smallest page, in CSS pixels, the game HUD fits: smaller squeezes it, larger shrinks the text */
const MIN_H = 560;
const MIN_W = 1180;

const desktop = !!(window as unknown as { desktop?: unknown }).desktop;

/** Played with fingers on a screen no larger than a tablet's. */
export const isHandheld = !desktop && matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 1100;

function fit(): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!meta) return;
  // the screen's own size, which the page's width doesn't change; some browsers don't swap it on turning
  const long = Math.max(screen.width, screen.height);
  const short = Math.min(screen.width, screen.height);
  const sideways = matchMedia('(orientation: landscape)').matches;
  let width: number | string;
  if (sideways) width = Math.round(Math.max((MIN_H * long) / short, MIN_W, long));
  // upright: a phone's narrow layout, but an open foldable or a tablet has the room for the full one
  else width = short < 600 ? 'device-width' : Math.max(MIN_W, short);
  const content = `width=${width}, viewport-fit=cover, user-scalable=no`;
  if (meta.content !== content) meta.content = content;
}

if (isHandheld) {
  document.documentElement.classList.add('handheld');
  fit();
  matchMedia('(orientation: landscape)').addEventListener('change', fit);
  // opening or closing a foldable changes the screen itself
  window.addEventListener('resize', fit);
}
