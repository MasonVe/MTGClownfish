// Plays bot-only games with the engine's memory capped, and prints a table of how each went.
// Usage: node scripts/memory-test.mjs [caps in MB, e.g. 384,512,768]     (after scripts/build-engine.sh; Node 22+)
// Desktop Java manages memory differently from Android, so this is a guide to what fits, not a promise.
import { spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync } from 'node:fs';

const caps = (process.argv[2] ?? '384,512,768,1024').split(',').map(Number);
const games = [{ name: 'Duel', format: 'constructed', players: 2 }, { name: 'Commander, 4 players', format: 'commander', players: 4 }];
const PORT = 7791;
const LOAD_MS = 4 * 60_000; // starting the engine
const GAME_MS = 7 * 60_000; // one game; still going then counts as surviving
const JAR = process.env.BRIDGE_JAR ?? 'bridge/target/forge-bridge-0.1.0.jar';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync('memory-logs', { recursive: true });

/** Keep trying until the engine answers, it dies, or time runs out. */
async function connect(isDead) {
  const until = Date.now() + LOAD_MS;
  while (Date.now() < until && !isDead()) {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
    const ok = await new Promise((r) => { ws.onopen = () => r(true); ws.onerror = () => r(false); });
    if (ok) return ws;
    await wait(500);
  }
  return null;
}

/** The fullest the heap was straight after a clean-up (MB): what was really in use, not litter waiting to go. */
function peak(gcLog) {
  const after = [...readFileSync(gcLog, 'utf8').matchAll(/(\d+)M->(\d+)M\((\d+)M\)/g)].map((m) => Number(m[2]));
  return after.length ? Math.max(...after) : null;
}

async function play(cap, game) {
  const tag = `${cap}-${game.players}p`;
  const log = `memory-logs/${tag}.log`;
  const gc = `memory-logs/${tag}-gc.log`;
  const out = openSync(log, 'w');
  const t0 = Date.now();
  let dead = false;
  const java = spawn('java', [`-Xmx${cap}m`, '-XX:+UseSerialGC', '-XX:+ExitOnOutOfMemoryError', `-Xlog:gc:file=${gc}`, '-Dbridge.dev=true', `-Dbridge.port=${PORT}`,
    `-Dforge.assets=${process.cwd()}/engine/forge/forge-gui`, '-jar', JAR], { stdio: ['ignore', out, out] });
  const exited = new Promise((r) => java.on('exit', () => { dead = true; r('crashed'); }));
  let turn = 0;
  let result = 'engine did not start';
  let load = null;
  const ws = await connect(() => dead);
  if (ws) {
    load = Math.round((Date.now() - t0) / 1000);
    const over = new Promise((r) => {
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.type === 'update') turn = Math.max(turn, m.state.turn ?? 0);
        if (m.type === 'notice' && m.kind === 'gameFinished') r('finished');
      };
    });
    ws.send(JSON.stringify({ type: 'start', ...game, allAi: true, skill: 'medium' }));
    result = await Promise.race([over, exited, wait(GAME_MS).then(() => 'still going at the time limit')]);
    // a game that never dealt didn't survive anything
    if (turn === 0) result = 'no game was played';
  }
  if (readFileSync(log, 'utf8').includes('OutOfMemoryError')) result = 'ran out of memory';
  const secs = Math.round((Date.now() - t0) / 1000);
  java.kill('SIGKILL');
  await exited;
  let used = null;
  try { used = peak(gc); } catch { /* it died before logging */ }
  console.log(`| ${cap} MB | ${game.name} | ${result} | ${turn} | ${used ?? '?'} MB | ${load ?? '-'} s | ${secs} s |`);
}

console.log('| Memory cap | Game | Result | Turns | Most in use | Engine start | Total |\n|---|---|---|---|---|---|---|');
for (const game of games) for (const cap of caps) await play(cap, game);
process.exit(0);
