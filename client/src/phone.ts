// Phones. The HUD is laid out in CSS pixels for a desktop window, and a phone held sideways is only about 900×400 of
// them, so the page is laid out on a wider canvas there and the browser scales it down to the screen. That keeps the
// pointer, element rectangles and the 3D camera in one coordinate space (as uiScale.ts does for the desktop app).
// Imported for its effect, before anything measures the window.

/** the shortest page, in CSS pixels, the game HUD fits when held sideways: smaller squeezes it, larger shrinks the text */
const LANDSCAPE_H = 560;

const desktop = !!(window as unknown as { desktop?: unknown }).desktop;

/** A phone: fingers, not a mouse, and a screen whose short side is a phone's. */
export const isPhone = !desktop && matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;

function fit(): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!meta) return;
  // the screen's own size, which the page's width doesn't change; some browsers don't swap it on turning
  const long = Math.max(screen.width, screen.height);
  const short = Math.min(screen.width, screen.height);
  const sideways = matchMedia('(orientation: landscape)').matches;
  const width = sideways ? Math.round((LANDSCAPE_H * long) / short) : 'device-width';
  meta.content = `width=${width}, viewport-fit=cover, user-scalable=no`;
}

if (isPhone) {
  document.documentElement.classList.add('phone');
  fit();
  matchMedia('(orientation: landscape)').addEventListener('change', fit);
}
