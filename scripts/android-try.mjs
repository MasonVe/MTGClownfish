// Installs the app on the connected phone (or emulator) and uses it: starts a duel with its on-screen buttons, then has
// bots play each other in it. Screenshots, the phone's log and a summary go to try/. Node 22+, adb on the PATH.
// Usage: node scripts/android-try.mjs PocketDeck.apk      (exit code 1 if anything that matters failed)
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const PKG = 'tabletop.clownfish';
// (always with a time limit: a phone that has stopped responding would otherwise hold this up for good)
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', maxBuffer: 1 << 28, timeout: a[0] === 'install' ? 300_000 : 30_000 });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync('try', { recursive: true });
let failed = false;
const say = (line, ok = true) => {
  if (!ok) failed = true;
  console.log(line);
  appendFileSync('try/summary.txt', `- ${ok ? '' : '**FAILED** '}${line}\n`);
};
const shot = (name) => writeFileSync(`try/${name}.png`, execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 28, timeout: 30_000 }));
/** The phone's log as it happens: all of it to try/logcat.txt, and what matters to this app printed here. */
let logged = '';
let printed = 0;
function follow() {
  const cat = spawn('adb', ['logcat', '-v', 'time'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const matters = / (I|W|E)\/(Clownfish|AndroidRuntime|System\.(out|err)|lowmemorykiller|libc|DEBUG|chromium|cr_)|OutOfMemory|ANR in|(died|Killing).*tabletop|Force finishing/;
  createInterface({ input: cat.stdout }).on('line', (line) => {
    appendFileSync('try/logcat.txt', `${line}\n`);
    if (!matters.test(line)) return;
    logged += `${line}\n`;
    if (printed++ < 700) console.log(`  phone: ${line.slice(0, 300)}`);
  });
  return cat;
}
const pid = () => { try { return adb('shell', 'pidof', PKG).trim(); } catch { return ''; } };
/** What the app's Java side holds (MB). */
const heap = () => Math.round(Number(/Java Heap:\s+(\d+)/.exec(adb('shell', 'dumpsys', 'meminfo', PKG))?.[1] ?? 0) / 1024);

/** Run code in the app's page, over the WebView's debugging port. */
async function page(code) {
  adb('forward', 'tcp:9222', `localabstract:webview_devtools_remote_${pid()}`);
  const target = (await (await fetch('http://127.0.0.1:9222/json')).json()).find((t) => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, x) => { ws.onopen = r; ws.onerror = x; });
  const answer = new Promise((r) => { ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) r(m.result); }; });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: code, returnByValue: true, awaitPromise: true } }));
  const { result, exceptionDetails } = await Promise.race([answer, wait(60_000).then(() => { throw new Error('the page did not answer in a minute'); })]);
  ws.close();
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}
const text = () => page('document.body.innerText.slice(0, 1500)');
const press = (what) => page(`(() => { const b = [...document.querySelectorAll('button, .menu-card')].find((e) => e.offsetParent && ${what}.test(e.innerText)); b?.click(); return b?.innerText ?? null })()`);

/** Wait for the engine, from a fresh start of the app. extra: more for the start command. Seconds taken, or null. */
async function launch(limitMs, ...extra) {
  adb('shell', 'am', 'force-stop', PKG);
  await wait(1000);
  logged = '';
  const t0 = Date.now();
  adb('shell', 'am', 'start', '-n', `${PKG}/tabletop.android.GameActivity`, ...extra);
  await wait(4000);
  while (Date.now() - t0 < limitMs) {
    if (logged.includes('engine ready')) return Math.round((Date.now() - t0) / 1000);
    if (logged.includes("engine didn't start") || !pid()) break;
    await wait(1000);
  }
  return null;
}

/** Bots only, watched from here. */
async function bots(name, format, players, limitMs) {
  adb('forward', 'tcp:7791', 'tcp:7777');
  const ws = new WebSocket('ws://127.0.0.1:7791');
  await new Promise((r, x) => { ws.onopen = r; ws.onerror = x; });
  let turn = 0; let over = false; let most = 0;
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'update') turn = Math.max(turn, m.state.turn ?? 0);
    if (m.type === 'notice' && m.kind === 'gameFinished') over = true;
  };
  ws.send(JSON.stringify({ type: 'start', format, players, allAi: true, skill: 'medium' }));
  const t0 = Date.now();
  while (!over && pid() && Date.now() - t0 < limitMs) { await wait(5000); if (pid()) most = Math.max(most, heap()); }
  const alive = !!pid();
  ws.close();
  say(`${name}: ${!alive ? 'the app died' : over ? 'finished' : 'still going at the time limit'}, turn ${turn}, ${Math.round((Date.now() - t0) / 1000)} s, up to ${most} MB of Java memory`, alive && turn > 1);
}

/** A person's seat, played from here by pressing OK: what the page is sent, animations' details and all. */
async function person(limitMs) {
  adb('forward', 'tcp:7791', 'tcp:7777');
  const ws = new WebSocket('ws://127.0.0.1:7791');
  await new Promise((r, x) => { ws.onopen = r; ws.onerror = x; });
  const send = (o) => ws.send(JSON.stringify(o));
  const kinds = new Map(); let turn = 0; let last = '';
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'request') send({ type: 'response', id: m.id, value: m.kind === 'choose' ? m.options.slice(0, m.min ?? 0).map((_, i) => i) : m.kind === 'order' ? m.options.map((_, i) => i) : m.kind === 'confirm' ? 0 : null });
    if (m.type !== 'update') return;
    turn = Math.max(turn, m.state.turn ?? 0);
    for (const ev of m.events) kinds.set(ev.event, Object.keys(ev).length - 1);
    const key = `${m.seq}|${m.prompt.message}`;
    if (m.prompt.ok?.enabled && key !== last) { last = key; setTimeout(() => send({ type: 'action', action: 'ok' }), 5); }
  };
  send({ type: 'start', format: 'constructed', players: 2, skill: 'easy' });
  await wait(limitMs);
  ws.close();
  const bare = [...kinds].filter(([, n]) => n === 0).map(([k]) => k);
  say(`A person's game: turn ${turn}, ${kinds.size} kinds of event, ${kinds.size - bare.length} with details (without: ${bare.join(', ') || 'none'})`, turn > 0 && kinds.size > 3 && bare.length < kinds.size / 2);
}

const pageOnly = process.argv[3]?.startsWith('page');
const mode = process.argv[3] === 'page-commander' ? 'Commander' : 'Duel';
const cat = follow();
try {
  // a phone held sideways, but few pixels: the emulator draws the 3D table without a graphics card
  adb('shell', 'wm', 'size', '432x960');
  adb('shell', 'wm', 'density', '160');
  adb('install', '-r', process.argv[2]);
  if (!pageOnly) {
    // the engine by itself (debug builds can leave the page out)
    const first = await launch(6 * 60_000, '--ez', 'engineOnly', 'true');
    say(`Engine, first start: ${first ? `ready in ${first} s, ${heap()} MB of Java memory` : `not ready (app ${pid() ? 'still running' : 'gone'})`}`, !!first);
    if (first) {
      await person(60_000);
      await bots('Bots, duel', 'constructed', 2, 4 * 60_000);
      if (pid()) await bots('Bots, four-player Commander', 'commander', 4, 5 * 60_000);
    }
    cat.kill();
    process.exit(failed ? 1 : 0);
  }
  // as a player sees it
  // (minutes: an emulator drawing 3D without a graphics card has little left for loading the engine)
  const again = await launch(9 * 60_000);
  say(`Engine with the game's page: ${again ? `ready in ${again} s` : `not ready (app ${pid() ? 'still running' : 'gone'})`}`, !!again);
  await wait(8000);
  shot('1-menu');
  say(`Pressed: ${JSON.stringify(await press(`/^${mode}\\n/`))}`);
  await wait(6000);
  shot('2-setup');
  const go = await press('/^start game/i');
  say(`Pressed: ${JSON.stringify(go)}`, !!go);
  let dealt = false;
  for (let i = 0; i < 80 && !dealt; i++) { await wait(3000); dealt = await page('document.body.classList.contains("in-game")'); }
  await wait(10000);
  shot('3-game');
  say(`A ${mode} game started from the app's own buttons: ${dealt ? 'yes' : 'no'}`, dealt);
  console.log(await text());
} catch (e) {
  say(`The test itself stopped: ${e.message.slice(0, 600)}`, false);
} finally {
  cat.kill();
}
process.exit(failed ? 1 : 0);
