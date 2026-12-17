/** Forge's stack and prompt text, tidied for display (the HUD and the stack's ability cards). */

export function tidyMessage(text: string): string {
  return text.replace(/ \(\d+\)/g, '').trim();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Forge's stack text for display: drop the "Opt (6) - " prefix, and turn its third-person phrasing for
 * the local player ("You scries 1. You draw a card.") into plain imperatives ("Scry 1. Draw a card.").
 */
export function effectText(raw: string, name: string): string {
  // (without Forge's bracketed context notes: "[Zone Changer: …]")
  let t = tidyMessage(raw.replace(/\s*\[[^\]\n]*:[^\]\n]*\]/g, '')).replace(new RegExp(`^${escapeRe(name)}\\s*-\\s*`), '');
  t = t.replace(/(^|[.!?]\s+)You (\w+)/g, (m, lead: string, verb: string) => {
    if (/^(may|can|must|might|control|have)$/i.test(verb)) return m;
    const base = /(ch|sh|ss|x)es$/.test(verb) ? verb.slice(0, -2) : /ies$/.test(verb) && verb !== 'dies' ? verb.slice(0, -3) + 'y' : /[^s]s$/.test(verb) ? verb.slice(0, -1) : verb;
    return lead + base.charAt(0).toUpperCase() + base.slice(1);
  });
  return t;
}
