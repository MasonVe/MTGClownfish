// Installs the app on the connected phone (or emulator) and uses it: starts a duel with its on-screen buttons, then has
// bots play each other in it. Screenshots, the phone's log and a summary go to try/. Node 22+, adb on the PATH.
// Usage: node scripts/android-try.mjs app-debug.apk      (exit code 1 if anything that matters failed)
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';

const PKG = 'tabletop.clownfish';
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', maxBuffer: 1 << 28 });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync('try', { recursive: true });
let failed = false;
const say = (line, ok = true) => {
  if (!ok) failed = true;
  console.log(line);
  appendFileSync('try/summary.txt', `- ${ok ? '' : '**FAILED** '}${line}\n`);
};
const shot = (name) => writeFileSync(`try/${name}.png`, execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 28 }));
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
  const { result, exceptionDetails } = await answer;
  ws.close();
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}
const text = () => page('document.body.innerText.slice(0, 1500)');
const press = (what) => page(`(() => { const b = [...document.querySelectorAll('button, .menu-card')].find((e) => e.offsetParent && ${what}.test(e.innerText)); b?.click(); return b?.innerText ?? null })()`);

async function engine(limitMs) {
  const until = Date.now() + limitMs;
  while (Date.now() < until && pid()) {
    if (adb('logcat', '-d', '-s', 'Clownfish').includes('engine ready')) return true;
    if (adb('logcat', '-d', '-s', 'Clownfish').includes("didn't start")) return false;
    await wait(1000);
  }
  return false;
}

/** Bots only, watched from here. */
async function bots(name, format, players, limitMs) {
  adb('forward', 'tcp:7791', 'tcp:7777');
  const ws = new WebSocket('ws://127.0.0.1:7791');
  await new Promise((r, x) => { ws.onopen = r; ws.onerror = x; });
  let turn = 0; let over = false; let events = 0; let most = 0; const seen = new Set();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'update') {
      turn = Math.max(turn, m.state.turn ?? 0);
      for (const ev of m.events) { events++; for (const k of Object.keys(ev)) seen.add(k); }
    }
    if (m.type === 'notice' && m.kind === 'gameFinished') over = true;
  };
  ws.send(JSON.stringify({ type: 'start', format, players, allAi: true, skill: 'medium' }));
  const t0 = Date.now();
  while (!over && pid() && Date.now() - t0 < limitMs) { await wait(5000); if (pid()) most = Math.max(most, heap()); }
  const alive = !!pid();
  ws.close();
  say(`${name}: ${!alive ? 'the app died' : over ? 'finished' : 'still going at the time limit'}, turn ${turn}, ${Math.round((Date.now() - t0) / 1000)} s, up to ${most} MB of Java memory, ${events} events (${seen.size} kinds of detail)`, alive && turn > 1 && seen.size > 3);
}

try {
  adb('install', '-r', process.argv[2]);
  adb('logcat', '-G', '16M');
  adb('logcat', '-c');
  let t0 = Date.now();
  adb('shell', 'am', 'start', '-n', `${PKG}/tabletop.android.GameActivity`);
  await wait(15000);
  shot('1-opening');
  const up = await engine(6 * 60_000);
  say(`Engine, first start: ${up ? `ready in ${Math.round((Date.now() - t0) / 1000)} s, ${heap()} MB of Java memory` : 'did not start'}`, up);
  if (up) {
    adb('shell', 'am', 'force-stop', PKG);
    adb('logcat', '-c');
    t0 = Date.now();
    adb('shell', 'am', 'start', '-n', `${PKG}/tabletop.android.GameActivity`);
    say(`Engine, later starts: ready in ${(await engine(4 * 60_000)) ? Math.round((Date.now() - t0) / 1000) : '?'} s`);
    await wait(8000);
    shot('2-menu');
    say(`Pressed: ${JSON.stringify(await press('/^Duel/'))}`);
    await wait(6000);
    shot('3-setup');
    writeFileSync('try/setup.txt', await text());
    const go = await press('/^(play|start|begin|shuffle|deal)/i');
    say(`Pressed: ${JSON.stringify(go)}`, !!go);
    let dealt = false;
    for (let i = 0; i < 40 && !dealt; i++) { await wait(3000); dealt = await page('document.body.classList.contains("in-game")'); }
    await wait(10000);
    shot('4-game');
    writeFileSync('try/game.txt', await text());
    say(`A duel started from the app's own buttons: ${dealt ? 'yes' : 'no'}`, dealt);
    await bots('Bots, duel', 'constructed', 2, 6 * 60_000);
    if (pid()) await bots('Bots, four-player Commander', 'commander', 4, 9 * 60_000);
    if (pid()) shot('5-end');
  }
} catch (e) {
  say(`The test itself stopped: ${e.message}`, false);
} finally {
  writeFileSync('try/logcat.txt', adb('logcat', '-d'));
}
process.exit(failed ? 1 : 0);
