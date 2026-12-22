# MTGClownfish handoff notes

Where the project stands and how to work on it: read this first when picking the project back up. Last updated
2026-12-16. `main` is the one place to work: Card Bling (the 3D cards), built on the `rebuilt-cards` branch, was
brought into it on 2026-12-16, and the app is built from it. Read "State on 2026-12-16" first; the older sections
below it are history and still-true reference.

## State on 2026-12-16 (read first)

**Branches and builds**
- Commit straight to `main`: no feature branches, no PRs, no pushing unless asked. `rebuilt-cards` is finished
  with (all of it is in `main`); don't commit to it or merge it again.
- "Rebuild" = `scripts/build-engine.sh` if the bridge or Forge changed, then
  `scripts/package.sh mac-apple-silicon`. The user runs the app from `dist/MTGClownfish-mac-apple-silicon/`, and
  packaging deletes that folder: check it isn't running first (`pgrep -fl MTGClownfish.app`, nothing on port
  7780), and ask them to quit it if it is.
- Test bridges always on their own port (`-Dbridge.port=7791`, client `?bridge=7791`), never 7777 (the user's
  app). Electron from `desktop/node_modules/.bin/electron` with a small script (`loadURL`, `executeJavaScript`,
  `capturePage`) drives the real client headlessly when the Chrome extension isn't connected; see "Testing recipes".

**Commander brackets** (on `main`, 6404b8d): the rules of the Commander Brackets update of **December 14, 2026**.
- The deck picker (`DeckSetup.pick`) badges each saved deck with its bracket, filters by it and shows 12 decks a
  page; random precon, precon browser, EDHREC and paste are a button row above. Saved decks are checked with
  `validateDeck` one at a time, once a run; precons carry their tag from `listPrecons` (`Brackets.tagOf`).
  The setup screen's seat tiles carry the badge too (`bracketFor`). Card Bling's example card is
  `ui/blingPreview.ts`: its own small renderer, disposed when the dialog closes.
- Paste a Commander list on the setup screen and its bracket shows under it (`decks.ts` `bracketReport`), with the
  cards behind it: Game Changers, permanent fast mana among them, two-card combos, mass land denial, extra-turn
  cards, each with the bracket it calls for and why. At the table each name carries its tag: "Quill (B3)" on the
  seat buttons and medals, "You (Player · B4)" on your own panel (`hud.ts` `bracketTag`, `main.ts`
  `refreshViewBar`). AIs too. Only the tag goes to the table, never the cards behind it (an opponent's deck is
  hidden information until played; same principle as the art decklists, which never go to another person).
- Brackets 1 and 2 allow the same cards (they differ only in intent), so a deck within them reads **"B1–2"**: the
  user's choice. B3 Clash: up to 3 Game Changers, none Permanent Fast Mana, no two-card combos. B4 High-Power: up to
  6 Game Changers, at most 3 fast mana, combos and extra turns allowed, no mass land denial. B5 Unlimited (old 4
  and 5 merged): anything. More than one extra-turn card is B4+ (one Time Warp is fine; Forge's old
  "chained extra turns" list now only counts as extra-turn cards).
- Where it lives: Forge's own `CommanderBracketCalculator` and its lists (`forge-gui/res/lists/gamechangers.txt`,
  new `gamechangers-fast-mana.txt`, plus Forge's own combo, mass land denial and extra-turn lists) brought to
  December's rules by **`engine/patches/0012-commander-brackets-december-2026.patch`**. The bridge's
  `Brackets.java` turns the result into JSON: `validateDeck` answers with `bracket` (full reasons), and each
  player's state carries `bracket` (tag only) for Commander games (`Brackets.seat` in `BridgeMain.launch`).
- **When Wizards changes the list again** (next check-in March 8, 2027; then June 21, October 4, December 13,
  2027): edit the two list files in `engine/forge`, the thresholds in the calculator if they moved, regenerate
  patch 0012 (`git -C engine/forge diff -- <its seven files> > engine/patches/0012-…`; run it from **bash**, since zsh
  doesn't split a `$FILES` variable), update `Brackets.RULES` (the date shown), rebuild. Check upstream Forge
  first: it may have updated the lists itself, and then 0012 needs reworking rather than re-applying.
- **Mass land denial list**: 0012 also takes eight cards off Forge's `mass-land-denial.txt`: five planeswalkers whose
  ultimate is all that touches lands (Liliana of the Veil, Liliana Dreadhorde General, Ajani Vengeant, Dovin Baan,
  Gideon Champion of Justice), and, at the user's word, Trinisphere (doesn't touch lands), Kudzu (one land at a
  time) and Strategy, Schmategy (only on a random roll). Damping Sphere, Bearer of the Heavens and Curse of the
  Cabal stay. Wizards' definition is cards that *regularly* destroy, exile or bounce lands, keep them tapped, or
  change their mana, without replacing them. Since mass land denial means Bracket 5, a stray entry is costly.
  If Forge's list changes upstream, check it the same way.
- The EDHREC random-deck buttons show the new bracket names; their URL slugs stay EDHREC's old ones (`edhrec.ts`).

**Forge** updated 2026-12-16 to upstream `da421d4` (from `b6f0116`): Griselbrand and Sylvan Primordial unbanned
(Dec 14), 162 commits of AI and rules fixes. Patch `0005` (keyword-only tricks) was dropped because upstream does
the same now; `0003`'s preview card is The Noble Serpent (its real name); `0006` re-made for moved code. Forge now
asks "Choose an ability" for alternative costs (Dash, Evoke, Bestow…); the keyword tests answer it. All **142**
keyword tests passed after the update.

**Card art kept on this machine** (2026-12-16, after Scryfall went offline for maintenance and every card showed a
stand-in face):
- `client/public/card-cache-sw.js`, a service worker registered in `main.ts`: images and symbols
  (`cards.scryfall.io`, `svgs.scryfall.io`) cache-first in Cache Storage `card-art-v1` (fetched as CORS, so the copy
  is readable and not quota-padded); Scryfall API GETs network-first with the kept copy on failure or an error status
  (`scryfall-api-v1`). Oldest tenth of the images go when the origin passes 4 GB. Storage is asked to persist.
- The batched lookups are a POST, so `scene/textures.ts` keeps each card's Scryfall object itself (`card-lookups-v1`,
  keyed by `keyOf`, prices/legalities/links dropped) and reads it back before asking Scryfall (`resolveCard`).
- `keepDeckImages` (called from `main.ts` at `starting`, every deck the player may know) resolves every card and
  fetches its normal, large and art images three at a time in the background, so a deck played once needs no Scryfall.
- A card with no art at all (never seen, Scryfall down) is drawn by the rebuilt-card renderer from the game's own card
  data (`rebuilt/face.ts` `localCardJson`: name, cost, type, Forge's rules text, P/T, colours; no art, a black window),
  plainly (no finish), as a still (`rebuilt/snapshot.ts`, registered with `setOfflineFace`); used for the table texture,
  the zoom and previews. Tokens, effects and unusual layouts keep the plain stand-in (`drawnFace`). Symbols fall back to
  their letters when the symbol list can't be had.
- Origins: the app is always `http://127.0.0.1:7780` (its own cache); dev servers each have theirs.
- Tested with a stand-in Scryfall over CDP (`Fetch` at the browser level, service worker included; mind that a
  `*scryfall*` pattern also catches `src/rebuilt/scryfall.js`): lookups and images kept, then with every Scryfall
  request failing a reload showed every card with no requests at all.

**Card Bling / rebuilt cards** (in `main` since 2026-12-16):
- Start-screen chip "Card Bling" (with a BETA pill): Printed (Scryfall images, the default) or 3D cards rebuilt
  from card data (`client/src/rebuilt/`), with a finish, a frame style and matching sleeves. Only your own cards
  wear it. Unsupported layouts (split, flip, battle, tokens) stay printed.
- The card name face is Beleren (`client/public/fonts/`), in the repo at the user's word.
- The shader lab (`shader-lab/`, gitignored) has its own copies of `foil.js`, `sleeve.js` and the rest: mirror
  finish changes. Not in the game yet: hover zoom of printed cards, art extension/upscaling.
- Art preparation (`client/src/cards/`): each art's depth (Depth Anything V2) and clean plate (subject painted out,
  ~1 s each) are kept for good in IndexedDB (`rebuilt-cards` database; storage asked to persist). Since e85b12d a
  saved deck picked or pasted for your seat starts preparing on the setup screen (`DeckSetup.prepareArt` →
  `prepareAhead`; the deck check returns the deck's `art` list), so the loading screen (30 s cap) rarely holds.
  Measured: a new 28-art deck ready 23 s after saving, then a 0.12 s hold; a deck seen before 1–2 s. Random
  precons can't be prepared ahead. Dev hooks: `window.__lastHold`, `window.__ahead`.
- Fixed on the way in: cost symbols were all the letter fallback (the HTTP cache held copies the
  CORS fetch refused: `rebuilt/scryfall.js` retries with `cache: 'reload'`); cards played from the hand kept their
  hover tilt and sank into the table, and flights could dip a corner under the mat (`cardMesh.ts` flat outside the
  hand; `table.ts` `keepAbove`).
- The ⌘/Ctrl radial menu is turned off (the user asked for it gone; `ui/radial.ts` is kept, the mana wheel uses its
  look) and the `keepAbove` landing fix is in.

## Work done on 2026-12-21

- **Pawprint modes** (Season of Loss): asked in the one modes dialog (`BridgeHumanPlayer.chooseModeForAbility` sends
  `costs` and `budget`; `Hud.buildModes` spends them and greys what no longer fits). Forge's own one-at-a-time prompts
  were right but showed no costs or what was left, and a second click replaced the first pick.
- **Counted amounts in brackets** (`bridge/Amounts.java`): "equal to the amount of life you gained this turn (5)" in the
  target prompt, the ability list and the Stack; Stack items that count something are re-worded each update (Forge
  words them once). Joined with a non-breaking space, since `tidyMessage` strips " (12)" card ids. The value is the
  count as things stand (Season of Loss's X shows the graveyard before its own sacrifices).
- **Badges:** player counters (energy, poison, experience, rad, tickets) are chips under the counts
  (`Hud.playerMarks`, flash and +/− on change); commander damage left the badge for a card shown on hover
  (`Hud.commanderDamageCard`).
- **Daggers** (`cardFx.daggers`) stab in steeply, a third of the blade buried, leaning back toward the thrower.
- **Blood in the shoals** (`blood.ts`, `uWater`): clouds that spread, curl, drift on `CURRENT` and thin away (9 s).
  GLSL gotcha met here: `long` is a reserved word.
- **The Ozolith → Super Shredder** report could not be reproduced (engine case and the real client both fine; no log of
  that game). Keyword suite: 145 cases.

## What it is

A desktop Magic: The Gathering table. A 3D, Arena-style client (Three.js) plays against Forge's rules engine and
AI, either 1v1 or 4-player Commander. Friends can join online through a relay. It ships as **MTGClownfish.app**
(Apple Silicon and Intel) and **MTGClownfish.exe** (Windows), each with its own trimmed Java runtime.

```
client/    Three.js table + HTML HUD (TypeScript, Vite). Built into the package; the bridge serves it
bridge/    Java WebSocket bridge: runs Forge headless, sends JSON state/prompts, takes clicks back
engine/    forge/ is a plain clone of Card-Forge/forge (git-ignored). patches/ holds our fixes to Forge itself
relay/     Cloudflare Worker + Durable Object per lobby: lobby codes, message passing, serves the web client
desktop/   Electron shell: starts the bridge hidden (bundled Java), shows the game, stops the engine on quit
scripts/   build-engine.sh, package.sh, play.sh (dev), smoke-test.mjs, keyword-test.mjs (+ keyword-cases.mjs)
docs/      this file, arena-reference.md (camera/layout measurements from Arena)
```

## Build, run, package

| Task | Command |
|---|---|
| Build Forge + bridge (also applies `engine/patches/*.patch`) | `scripts/build-engine.sh` |
| Dev: bridge + Vite client in the browser | `scripts/play.sh` (bridge on ws 7777, client on 5173) |
| Headless full game | `node scripts/smoke-test.mjs commander 4` (needs a running bridge on 7777) |
| Keyword suite (149 cases, ~15 min: run it in the background) | `node scripts/keyword-test.mjs 7791 [name regex]` (a `-Dbridge.dev=true` bridge on its own port) |
| Desktop packages (zips into `dist/`) | `scripts/package.sh` for all three; `scripts/package.sh mac-apple-silicon` (or `mac-intel`, `windows`) for some. Must run on an Apple Silicon Mac |
| Client type check / build | `cd client && npx tsc --noEmit && npx vite build` |

- **Forge version.** The bridge pom defaults `forge.version` to a stale 2.0.16. Always build against the version
  Forge declares, which is what `build-engine.sh` does. If you rebuild only the bridge by hand, pin it:
  `REV=$(ls ~/.m2/repository/forge/forge-gui | grep SNAPSHOT | sort -V | tail -1); cd bridge && mvn -q -B package -Dforge.version="$REV"`.
  Building against the old version runs October's engine against today's card scripts, and some cards crash game
  setup (Dragon Whelp: "EndOfTurn not found in ApiType").
- **Updating Forge.** `git -C engine/forge fetch && git -C engine/forge merge --ff-only origin/master` (it's a
  shallow clone; `rev-list --count` is meaningless, count by date instead), then `scripts/build-engine.sh`, the
  smoke test and the dev-mode checks below. Or set `engine/FORGE_REV` to the new commit and run
  `build-engine.sh`, which takes the patches off, checks out, re-applies them and stops on any that no longer
  apply (check each hunk: `git apply --include=<file> --check`, then `--reverse --check` to see if upstream already
  has it). Last updated to `da421d4` (2026-12-16).
- **Engine patches** (`engine/patches/`): applied in order by `build-engine.sh`, once per checkout. A patch that
  no longer applies stops the build. Current patches:
  - `0001-total-mana-symbols-exile-cost.patch`: exile costs with "N or more mana symbols of a colour among the
    chosen cards" (Baron Helmut Zemo) can be paid. Adds a running count to the picker and holds OK until the
    total is met.
  - `0002-baron-helmut-zemo-copies-this-activation.patch`: card script, `Defined$ ExiledCards` (only this
    activation's exiled cards, as they are in exile; `Exiled` is the pre-move LKI and gets dropped by PlayEffect,
    `ExiledWith` is every card ever exiled with Zemo).
  - `0003`, `0004`, `0006`: Nauctis previews (The Noble Serpent), the AI threat judge (removal/counter
    priorities), Equipment stays put. (`0005`, keyword-only tricks, was dropped on 2026-12-16: upstream has it.)
  - `0007-convoke-shows-what-can-tap.patch`: the convoke/improvise/waterbend prompt names the creatures or
    artifacts it can tap (and those tapped so far) in its Selection, so the table lights them up; it named none.
  - `0008-auto-pays-emerge-and-offering.patch`: Auto (and so the client's auto-pay) pays what an emerge or offering
    spell still costs. Working out the Auto plan, a test payment, reset the chosen creature on the spell, and Auto
    then refused to pay ("nothing was chosen"), leaving the last mana to tap by hand.
  - `0009-ai-look-ahead-stops-runaway-effects-and-token-cap.patch`: the AI's deadlines were only checked in AI code,
    between its decisions, so one expensive action played out in a simulated copy (Second Harvest under ten Adrix
    and Nev: 9 × 1024 tokens) ran for as long as it took and the AI hung for good. `Game.checkSimulationBudget()`,
    called from zone changes, static-ability passes, each token made and each resolution, now stops a copy at the
    rollout's deadline or the AI's (`Game.SimulationTimeUp` / `AITimeoutTracker.Expired`); it does nothing in the
    real game. Also caps tokens at `TokenEffectBase.MAX_TOKENS_PER_PLAYER` (500) per player, logged when it cuts
    (the real resolution stalled too, and the table can't draw thousands), and keeps 31+ doublers from overflowing
    int to zero. Tests: `RunawayEffectTest` (Forge) and the keyword suite's "token cap" case.
  - `0013-ai-blocks-lethal-commanders-and-keeps-counterspells.patch` (2026-12-19): an AI facing lethal commander damage
    looked up the attackers of the *first* opponent at the table, so any other seat saw none and never blocked; the bar
    for a good trade follows the format's starting life (it was 75 points in Commander, now 35); the look-ahead can't
    use a counterspell `RemovalJudge.counterNow` says to keep. The judge always answers now: left to Forge, anything of
    mana value 3 or more is countered. Test boards with the AI in seats 2 and 3, not only the first: seat 1 hid the bug.
  - `0014-cast-from-zone-known-before-the-stack.patch` (2026-12-21): "can't cast spells from anywhere other than their
    hands" (Avatar's Wrath, Drannith Magistrate) asks where a spell was cast from, which Forge only records once it's on
    the stack. Asked earlier (the AI's look-ahead, suspend), it now takes the zone the card is in. Before, the AI above
    Easy cast nothing from hand. The bridge's own check (`whyNot`) does the same on a copy of the card.
  - `0010-ai-opponent-threat-and-expert-profile.patch`, `0011-mana-pool-says-what-it-pays-for.patch`: see their
    headers.
  - `0012-commander-brackets-december-2026.patch`: Forge's bracket calculator and Game Changers list brought to the
    Commander Brackets update of 2026-12-14 (see "State on 2026-12-16").
  Prefer fixing in the bridge when possible; patch Forge only for bugs the bridge can't reach from outside.
- **Interface size** (`client/src/uiScale.ts`): the HUD is laid out in CSS pixels tuned at the desktop window's
  default 1600×1000, while the 3D table fills any window. In the desktop app the page zoom (Electron `webFrame`,
  through the preload) scales the whole page so the HUD keeps that proportion: Auto = min(w/1600, h/970), never
  below 1, times the Settings "Interface size" (80–150%), capped so the page never lays out smaller than the
  1100×700 minimum window, in 5% steps. Page zoom (not CSS `zoom`) keeps the pointer, rects and the labels pinned
  over 3D cards in one coordinate space; the camera frames by aspect only. The View menu's ⌘+ / ⌘− / ⌘0 step that
  setting. The stage counts its pixel ratio in screen points (`2 × zoom`), so zooming doesn't blur the table. In a
  browser there's no setting: the browser's own zoom does the same.
- **Environments** (`client/src/scene/environments.ts`, chosen on the setup screen, `settings.environment`): each is
  one floor fragment shader over the shared table uniforms (mat boxes, circle, commander colours, `uMatLost`), so it
  fits every seat layout. The Blender-built arenas (Orzhov basilica, Selesnya enclave, Boros fortress) each have a
  folder in `arenas/` with a README: the floor and lightmap rendered from scripts, props exported through the
  blender-to-web skill and laid out round the mats by `scene/arenaSet.ts`. Ritual: the floor painting, lava cracks, embers. Meadow: earth clearings at the mat edges
  (a strip of meadow parts duel mats, ~1.3 apart), clover and flower fringe in commander colours, wind-swept grass
  (`WIND_GLSL` gusts shared with the 3D blades in `meadowGrass.ts`), cloud shadows. Shoals: sandbars with lapping
  foam, turquoise-to-blue depth, caustics, sun glints. Mat outlines go through `matShape` (rounded, wandering only
  where no other mat is near). Defeat in the meadow (`scene/vines.ts`, from `Table.overgrown`): one orchestrated beat. The lost board is read
  as clusters (cards closer than `MERGE_GAP` are bound together, so neighbouring clusters' brambles never meet).
  Over each, crossings are laid side by side, slanted across its short side, and threaded by thick brambles in the
  manner of tentacles (`GIRTH` 0.6, up to `SERPENT` crossings each; smooth broad arches, the growing tip tapered to a
  point, dark olive with a fluted, slowly twisting fibrous grain, sparse amber thorns) that coil round the cards: out
  of the soil at the origin, over the cards, back under them through the soil, over again, into the exit; neighbours
  coil opposite ways. A collar of heaped soil rises round each hole as a bramble breaks through (so the floor's cut
  never shows) and falls in at the second tug. All start together. They constrict: each arch draws down to a low
  round superellipse just high enough to clear its tallest card edge to edge (`tightHeight`), the body drawing in
  with a slow swell along it; the board shudders (mostly a twist, so no corner dips under the floor). Then they drag
  it under in three tugs (`T.tugs`: a strain that still clears the cards, the cards dragged under ahead of them,
  then the brambles), each with a squeeze pulse, a thud and a jolt, the cards leaning into the pull, thorns folding
  away as their stretch of body passes under the soil. The body slides along its course like a snake: the tube stays put, but its thorns ride along it (each has a distance along the body, placed by the shader at that distance plus `uFlow` from `uPath`, a float texture of each bramble's resampled course: loose and tight centres and an outward direction) and the fluted grain is laid on by distance less the flow; the flow runs while they grow, crawls while they hold, and surges with each tug. Thorns come up out of the origin holes and dive into the exits. The tube is wound outward (ring n → b = t × n); an inside-out
  tube shows its far wall and looks hollow where it meets the floor. Loose and tight paths are blended in the vertex
  shader; all of a defeat's brambles, thorns and nodules included, are one mesh: each stud vertex is tied to the tube point it grows from, so studs ride the writhe, constriction and squeeze, and grow and go with the tube (thorns only point outward). As the last of it goes under, the
  whole area consumed heaves up as one heap of dark fresh-dug soil (`Heap`: a smooth union of the cards' padded footprints, so its
  outline is the board's own, easing up from a mossy foot, value-noise relief), and headstones (extruded, carved
  R.I.P. canvas face, leaning back to read from the overhead camera) pop out along its crest, 1-4 by its length; the
  grass regrows round it (`setMatLost`, 2.4 s in). Then one or two crows (`scene/crows.ts`, primitive-built like the
  goat) fly in from one side, glide down, flare and land on the heap, and keep working it: pecking in bursts,
  hopping to fresh spots (`Perch.ok`: on the heap, clear of the headstones), cocking their heads. The grave stays until the next game; for a loss before you joined
  (`grave(mat, false)`) it's heaped over the mat's middle, since the board it took is unknown.
  The shoals' defeat is still a stand-in (under the tide, cards dissolve); the ritual mat collapses.
  Each open-air table has life of its own, placed on open ground the camera sees (`envLife.ts`: clear of the mats
  and of every card, since piles sit just outside the mats; placed 1 s after a layout so the camera has settled).
  The places go to the floor as `uSpots` (x, z, r, kind). Meadow: wildflower patches (painted blooms plus 3D flowers
  in `meadowGrass.ts`, mostly one `PATCH_HUES` colour each), long/short grass swathes (`grassLen`, mirrored in JS by
  `grassLenAt` for blade placement), and lawns grazed short by the goat (`goat.ts`: a primitive-built model that
  grazes, looks about and walks between lawns on straight paths that keep off mats and cards), and cloud shadows
  (`clouds.ts`: one tileable cloud map drifting on the wind; a multiply-blended sheet at y 0.32 shades the ground and
  the cards on it, the blades and flowers read it in their shaders, the goat samples it in JS). Shoals
  (`shoalsLife.ts`): rock formations (faceted meshes, sometimes a sea stack; `uRocks` for their foam and shallows),
  seagrass beds (`uSpots`), and fish simulated in JS (a school and a big fish that live in the water nearest the
  table's centre, the 4-player lagoon; a roaming ray, loners and school; followers hold station on their lead), drawn in the floor shader from
  `uFish` as silhouettes under the water with shadows on the bed. Debug: `__debug.stage.grass.goat`,
  `__debug.stage.shoals`.
- **Keyword suite** (`scripts/keyword-test.mjs`, cases in `keyword-cases.mjs`): each case sets up a board with
  `devState`, plays the keyword out as the client would (clicks carrying the prompt number, Auto payment, dialogs
  answered by regex) and checks life, zones, counters or what was offered. Things that bit while writing it:
  - Updates carry only changed cards, and a new board drops old ones without a word: trust the players' zone lists.
  - A board set up mid-turn keeps the turn's history (cards drawn, spells cast: storm, miracle), and
    `removesummoningsickness` also clears it on cards in hand. Cases that need a fresh turn set up the AI's end step
    and pass into the next turn.
  - Forge passes priority by itself when the player has nothing to do, carrying the game on (the AI recasting what
    a case bounced): every board gets a Tormod's Crypt so the player always could act.
- **Packaging gotcha.** A Finder window open on `dist/` writes `.DS_Store` files back while folders are being
  deleted. `package.sh` retries the deletion, but closing that window avoids the problem.
- **Rebuilding for the user:** "rebuild" means the Apple Silicon app only (`scripts/package.sh mac-apple-silicon`).
  Build all three only when asked for new distributables. Don't quit their running app to relaunch it; tell them to
  reopen it. When they ask to try a change first, point them at `scripts/play.sh` and http://127.0.0.1:5173/.
- **"Wants access to your Documents folder" on launch:** the app run from `dist/` lives under `~/Documents`, and
  its bundled Java reads Forge's data from inside the bundle. Ad hoc signing means each rebuild is a new app to
  macOS, so it asks again. Running a copy from `/Applications` should stop it (inferred, not yet confirmed by the
  user). A Developer ID signature would make the answer stick across rebuilds.

## How the pieces talk

- **The bridge's view of a player** is `SocketGuiGame` (Forge's `IGuiGame`). It turns state into JSON updates
  (`Serializer`), sends prompts (`ok`/`cancel` buttons, `input` = Forge input class, `selection`), and asks
  questions as `request`s (`choose`, `confirm`, `order`, `input`, `reveal`, `distribute`).
- **`BridgeHumanPlayer.Controller`** (a `PlayerControllerHuman`) holds the human-side hooks:
  - `chooseSpellAbilityToPlay()` runs on the game thread at every priority. It decides whether auto-pass may skip
    (Forge's own "anything to do?" scan undercounts), and it offers Zemo's boast.
  - `playChosenSpellAbility()` refuses abilities whose costs can't be paid.
  - `confirmPayment()` pays your own abilities' costs without asking (fetchlands, Treasures, life) unless Confirm
    activation costs is on, except a nonland permanent sacrificing itself for a non-mana ability (Dauthi
    Voidwalker): that always asks, since Undo can't bring the card back.
  - **Pass Turn is a full yield.** `BridgeMain` turns every Forge `YIELD_INTERRUPT_ON_*` preference off at
    startup (Forge's defaults ended the yield on any opponent spell, even AI against AI, and on being attacked), and
    a press isn't refused for an opponent spell the table hadn't shown yet. Required decisions (blocks, targets for
    your own triggers, discards) are still asked; only a press for a turn already over is dropped. Keyword case:
    `Pass Turn: holds through the whole opponent turn…`.
  - **Pass Turn's menu** (until end of turn, or until your next turn) opens on right-click (`Hud.openPassMenu`); it
    used to take a 1.5 s hold.
  - `chooseCardsForConvokeOrImprovise()`: Forge chooses targets *before* the creatures to tap, so the target prompt
    of a convoke/improvise spell carries `tapsFor` and says so, and aiming destroy/damage/a curse (`hurtsCard`) at
    your own permanent asks first. The tap prompt's buttons are relabelled in `SocketGuiGame.updateButtons`:
    **Auto** while nothing is picked (OK, caught by `noteOkPressed`; `autoConvoke` taps creatures for as much of
    the cost as they can pay, coloured symbols first, smallest and least useful in the coming combat first), then
    **Done**; **Mana only** is Forge's Cancel (taps none; the spell goes on). The client re-arms auto-pay on those
    buttons, so what the creatures leave is paid from lands automatically. Keyword cases: `convoke: …`.
- **Face-down cards you may look at, off the battlefield** (Gonti's exile, an impulse draw exiled face down; not a
  morph, whose real face would bring its real P/T): the state is
  serialized per viewer with `SocketGuiGame.mayPeek`, which sends the real face but keeps `faceDown: true` and adds
  `peek: true`. Only then do they reach your playable-from-exile band; the client shows them face up in exile only.
- **Hit counters** (Mari, the Killing Quill; Etrata, the Silencer): exiled cards with one leave their owner's exile
  pile and lie in a row across the middle of the table (the gap between a duel's mats, the open middle at three or
  four), grouped by owner, each group under a crimson label ("Vesna · 2 hit cards"): Mari takes a counter off a card
  the damaged player owns, Etrata counts three per owner. With its counter gone a card goes back to its pile. A
  click on one picks it rather than opening the pile. Forge names the counter `Hit` (`hitCounters` in
  `scene/layout.ts`). In devState: `aiexile=Grizzly Bears|Counters:HIT=1`, and set `activeplayer`/`activephase`,
  or applying the state fails (an index of -1 in `GameState.applyGameOnThread`).
- **The client:**
  - `main.ts` routes messages and wires handlers.
  - `game/table.ts` holds card objects, the update pipeline and animations.
  - `scene/` holds the 3D side: `stage.ts` (renderer, frame governor, floor shader, post passes, embers),
    `cardMesh.ts` (card, badges, token tag, dissolve), `fx.ts` (sparks, arrows), `magic.ts` (sprite spell effects),
    `spotlight.ts` (commander cast), `collapse.ts` (a lost player's mat), `layout.ts`, `textures.ts`.
  - `ui/hud.ts` holds all HTML UI: prompt, buttons, The Stack, zoom, dialogs, menus, Settings, player badges.
  - `ui/decks.ts` is deck setup, `ui/lobby.ts` is online play, `ui/buildin.ts` the menus' build-in/out helpers.
  - `audio.ts` synthesizes every sound and the music bed (see "Starting points for the next session").
- **Card effects with Blender pieces** (`effects/` README, `scene/cardFx.ts`): indestructible's shield, a targeted
  exile's void hand, a green destroy's claw, a black destroy's daggers, Chaos Warp's swirl, an overloaded Cyclonic
  Rift's tornadoes. They key off the `cause` the bridge tags on each card's zone change (`Causes.java`: the spell's
  name, colours and caster, the effect that moved it, whether it targeted that card, whether it was overloaded). In dev
  builds `window.__slow = 0.3` slows the table's effects for screenshots.
- **The stack is a fan of cards at the right of the screen** (`layout.ts` `STACK_FAN`, `stackFanLayout`, after
  Arena's `StackCardHolder`; docs/arena-reference.md). The next to resolve stands square to the screen on the right;
  older items fan out to its left behind it from one shared hinge at their bottom middle (0.6 left of the top card's
  bottom middle, 0.85 behind it), like a hand of cards: each swings its top 5° further left (20° in all), all turned
  35° away, each 0.05 further back along their common facing so none cuts through another; 10 shown. Cards are 1.7x a
  battlefield card's size (`STACK_FAN.scale`; 2x left the prompt covering the top card's corner). The top card stands
  against the right edge (24 CSS px in), its top 20.5% down the window, and moves from there only as far as it must to
  stay below the badges reaching the right column (their notes included) and above the prompt box (`Hud.stackRoom`,
  `Table.stackFrame`); relaid out on resize and when the prompt box changes size (`Table.replaceStack`), spells and
  abilities together. A spell is its own card (it flies in and stays; one that arrives unseen grows in place,
  `Table.intoStackFan`). An ability or trigger gets a card of its own (`scene/abilityCard.ts`) that looks as its source
  does on the table, by `CardObject.update`'s rules: the printed image (with its printing's foil) and a plate over the
  text box naming the kind and the effect; or, when the source wears Card Bling, the live 3D face (`face.ts`
  `abilityFaceAssets`: no cost or P/T, the kind in the type line, the effect as rules text; same frame and finish).
  Tokens and layouts the builder can't draw stay printed, as they do on the table. It comes out of its source when
  that's in sight; picking reports it as a negative id (`abilityPickId`), which `Input` doesn't click and `main.ts`'s
  hover turns into the source's zoom plus the ability's text. Hovering any card in the fan shows its targets.
  - No caption or labels on the fan (the user didn't want them). The panel is a tab (top 18%, right) only while the fan
    isn't showing (`Hud.setStackFanShown` from `Table.stackFanShown`: it would sit on the top card); S opens the whole
    list (with the "Always pass" chips) either way. While the list is open the fan moves off the right edge (`Table.setStackListOpen`). It also moves aside on its own while a battlefield card you're
    asked to pick lies under it (`Table.fanCoversPick`), never when a stack card itself can be picked.
  - Tethers and effects start on the table under the item's card in the fan (`inStackFan`, `stackArrowEnd`,
    `effectOrigin`), else at the panel or its tab (`hud.stackAnchor`), as when the fan is aside.
  - Forge's stack text is tidied in `ui/stackText.ts` (shared by the HUD and the ability cards). Opponents' casts still
    get the centre-screen reveal (`hud.revealCast`) on their way into the fan.
- **Piles fan out on hover** (`layout.ts` `fanAround`, `Table.hoverFan`): a pile of identical lands or tokens under
  the pointer opens up the table, each card overlapping the one below with a strip showing, lifted over the board,
  so each can be tapped or picked (Planetary Annihilation's six lands). It fans upward, not sideways, so the piles
  beside it stay reachable; it closes 280 ms after the pointer leaves it.
- **The client's card cache:** each update sends only the cards still in play; the client merges them over the
  last known copies, so a card that stops existing keeps its last report. A card missing from every zone list is
  kept where it is while its last zone says it's between zones, except tokens (copies count), which go at once.
- **Dev mode** (`java -Dbridge.dev=true …`): the client message `{type:'devState', text}` applies a Forge
  GameState to the running game. Keys:
  - `humanbattlefield=Card|Counters:P1P1=2|Id:900;…`
  - `humangraveyard=…`, `humanexile=Card|ExiledWith:900`
  - `aiputonstack=Wrath of God;…`
  - `t:Name,P:2,T:4,Cost:…,Types:Creature-Zombie,…` (a token)
  - `activeplayer=human`, `activephase=MAIN1`
  - `humancommand=Card|IsCommander` makes a commander. `humanlibrary=…` sets a library (set one for every
    player, or the next draw loses the game).
  - More than two players: `p0life`…`p3life`, `p0battlefield`, etc. (`human`/`ai` are p0/p1). After someone
    loses, the indices renumber over the players still in (a board naming four players in a three-player game
    throws "Non-matching number of players").
  - **Always** set every player's life (a player left out gets -1 and loses). Life 0 makes that player lose,
    which is the easy way to test a loss.
  - Apply it only once you have priority, not during the mulligan, and not mid-combat (one applied during an
    attack declaration left Forge with no defender). Several boards in one game can leave stale state: start a
    fresh game for a clean test.

## Testing recipes that worked

- **Protocol-level scenarios (node).** Open `ws://127.0.0.1:<port>` and send `{type:'start', format, players}`.
  Answer `request`s, and press OK until the prompt's `input` is `InputPassPriority` with your priority. Then send
  `devState`, and drive with `{type:'action', action:'ok'|'cancel'|'card', id}`. Run the bridge on a spare port
  (`-Dbridge.port=7790 -Dbridge.logs=<dir>`). Read results from the game log under `bridge.logs`.
  - Pace clicks: allow about a second between picks, or you'll read updates that haven't caught up.
  - Decide the phase from the prompt text (e.g. "postcombat" and OK enabled), not from `state.phase`, which runs
    ahead of the prompt.
- **Real client in headless Chrome (CDP).** Build the client with `--outDir <dir>/new --base /new/` and serve
  `<dir>` with `python3 -m http.server`. Copy `client/public/table-floor.jpg` and the logos to the server root.
  Open `index.html?bridge=7790`.
  - Launch `Google Chrome --headless=new --remote-debugging-port=9333 --user-data-dir=<fresh>` and drive it
    over CDP from node (`Runtime.evaluate`, `Input.dispatch*`, `Page.captureScreenshot`).
  - The debug port is sometimes on `127.0.0.1`, sometimes on `[::1]`: try both.
  - A fresh profile can take 30–60 s to start.
  - Headless starts CSS animations late, so pause them and step through instead:
    `document.getAnimations().forEach(a => { a.pause(); a.currentTime = t })`.
  - In zsh, `set -- $var` doesn't split words: pass numbers explicitly.
  - Without the Chrome extension, `--headless=new --screenshot` works for static pages, but it catches CSS
    fade-ins midway.
  - Three.js animation can't be paused like CSS: take bursts of screenshots ~120–300 ms apart instead.
  - Hover goes through raycasting, so send real mouse moves (`Input.dispatchMouseEvent` `mouseMoved`), not DOM
    events. HTML hovers (badges) do respond to a dispatched `mouseenter`.
  - Capture the game socket by wrapping `WebSocket.prototype.send` in `Page.addScriptToEvaluateOnNewDocument`;
    then `devState` and actions can be sent from the page, and its messages read.
  - Dialog option cards are `.choice-cards .thumb` buttons; prompts' buttons are found by their text.
- **Real client in Electron (no Chrome extension needed).** A ~20-line `main.js` run with
  `desktop/node_modules/.bin/electron`: a hidden `BrowserWindow` loads the dev client
  (`npx vite --port 5199 --strictPort` in `client/`, then `http://localhost:5199/?bridge=7791`), steps go through
  `webContents.executeJavaScript` (click buttons by their text, fill `.paste-area` and dispatch `input`), and
  `webContents.capturePage()` takes screenshots. Its profile (`~/Library/Application Support/Electron`) persists
  between runs, which is what timing a second, cached game needs. In dev builds `await import('/src/…')` reaches
  live modules. A bridge started with `-Dclient.dir=<app>/Contents/Resources/game/client -Dclient.port=7792` serves
  the packaged client, as the app does. Clear `localStorage` (keep `mtgclownfish.settings`) between runs, or saved
  decks change what the setup screen shows.
- **A bridge driver over HTTP** (one node process holding the socket, taking `?send=`/`?card=`/`?ok`/`?req=`
  queries and printing the prompt, selectable cards and zones) made long scripted scenarios easy to step. Use
  `curl -g`, or curl treats `[0]` in a URL as a pattern and sends nothing.
- **Performance.**
  - Most reliable measure: `ps` CPU of all Chrome processes with the game in a throwaway `--app` window.
  - macOS GPU "Device Utilization" (`ioreg -c IOAccelerator`) is only a rough guide (it's relative to the GPU's
    current clock).
  - Bridge: `ps`, `jstack` samples, `jstat -gcutil`.
  - GPU power is the number that matters for heat, and can be read without root: IOReport's "Energy Model" group,
    channel "GPU Energy" (mJ between two samples). Take the median of 1 s samples, drop the odd 0, and subtract what
    the Mac uses with the table not drawing. GPU *time* misleads: it stretches as the clock drops.
  - Measure with the user's own settings. On 2026-12-19 the 3D cards (molten, full art) were about 85% of the GPU's
    power at an idle prompt; every earlier pass had measured printed cards.
  - A locked screen throttles hidden windows to 1 fps: use Electron's `offscreen` mode then.
  - Rules that keep it cool: a card's finish and frame are compiled in (`setLook` in `rebuilt/face.ts`), never chosen
    by a uniform; `discard` is compiled in only while a card dissolves; the hand's pass has its own root scene
    (`Stage.overlay`); endless CSS animations are `paused` and listed in `ui/ambient.ts`; per-frame HUD code writes to
    the page only when something changed.

## Conventions

- **Commits:** one long, plain-English paragraph saying what changed for the player and why, ending with the
  `Co-Authored-By` line. Commit straight to `main`, and never push
  without being asked.
  `New Design Reference/` and `client/public/clownfishlog.png` stay untracked.
- **YAGNI:** make the smallest change that does the job, verify it in a real run (screenshots, scenario
  scripts), and report what was and wasn't verified.
- **Design:**
  - The look lives in `theme.css` (the "arcane arena" redesign: slate panels, gilt rims, arcane blue/violet
    highlights). `style.css` keeps layout and behaviour.
  - **Alegreya is the only typeface:** `var(--display)` in CSS and `CANVAS_FONT` for text drawn on canvases.
    Numbers use lining figures page-wide. Canvas text can't, but Alegreya's digits read fine on badges.
  - Respect `prefers-reduced-motion`.
- **Settings** (`client/src/settings.ts`, saved in localStorage) cover frame rate, effects, table detail and
  resolution. The renderer reads them every frame or subscribes with `onSettings`.

## Notes for VFX work

- **three.js is r186** (0.186.1), the version the installed `threejs-*` skills are written for: load the matching
  skill before effect work (`threejs-shaders`, `threejs-postprocessing`, `threejs-performance`,
  `threejs-geometry`, `threejs-textures`, `threejs-materials`, `threejs-animation`). The client is WebGLRenderer
  + GLSL, so the skills' WebGPU/TSL sections don't apply. The stage clock is `THREE.Timer`; shadows use
  `PCFShadowMap`, which honours `shadow.radius`.
- **Post passes:** RenderPass → UnrealBloomPass (threshold 1.02) → the hit pass (colour split on blows, plus the
  spotlight vignette: `stage.hitPulse`, `stage.setSpotlight`; it runs only while either shows) → OutputPass.
  Then the overlay layer is drawn untouched.
- **Bloom:** anything above ~1.0 glows and spreads. Keep broad surfaces (magma, light sheets) below it and let
  only thin peaks cross it, or a whole area washes out (both effects today needed toning down for this).
- **Per pixel, not per vertex:** values interpolated across mesh triangles show the triangles (stair-stepped
  edges). Work out anything with a visible edge in the fragment shader; the collapse shares one GLSL block
  between both stages for this. Use gradient noise, not value noise, for anything seen up close, and
  `fwidth`-based smoothsteps for anti-aliased edges.
- **Matching the floor:** `stage.floorUniforms()` shares the floor painting's uniforms by reference, and
  `FLOOR_RING_V` maps world positions onto it, so an effect can draw the battlefield exactly as it is.
  `stage.setFloorHoles()` stops the floor drawing inside boxes (for anything that goes below it). The mats'
  lava palette is `TINT = vec3(1.0, 0.3, 0.04)` with a white-hot peak.
- **The commander spotlight** (`spotlight.ts`): an additive shader plane in the camera rig (main pass, so it
  blooms) behind a card held on the overlay layer at `SPOT_POS`/`SPOT_SCALE`, plus the vignette. A pattern for
  other "hold a card centre stage" moments.
- **The collapse** (`collapse.ts`): a gsap timeline drives uniforms, shakes, sounds and particle bursts over
  `COLLAPSE_SECONDS`; the table awaits it, and `table.settled()` lets the game-over screen wait for it.

- **Particles:**
  - New emitters should gate each emission with `particleAllowed()` (it handles Full/Reduced/Off).
  - Keep a live count and register `stage.onBusy(() => live > 0)`, so Auto frame rate runs at 60 fps while they
    animate.
  - Skip per-frame work when nothing is alive (see `fx.ts` and `magic.ts`: `live`/`cleared`).
- **Animation:**
  - Anything animated outside gsap and particles should call `stage.wake()` while it moves.
  - gsap tweens are detected automatically (`gsap.globalTimeline.getChildren`). Don't add infinitely repeating
    tweens, or Auto will never drop to 30 fps.
- **Shaders:**
  - The floor shader (`stage.ts` `buildTable`) has a `LOW_DETAIL` define for Table detail: Low, plus early-outs
    (fully painted floor, more than 3.6 units from every mat edge) that keep High identical but cheaper.
  - New heavy shaders should get a Low path too.
- **Shadows:** redrawn only on frames where something moves (`shadowMap.needsUpdate`), plus a slow idle
  refresh.
- **Overlay pass:** hand, stack and command-zone cards render in `OVERLAY_LAYER` after post-processing, so
  their art keeps its true colours. Meshes attached to those cards must switch layers too (see `setSpace`).
- **Measuring cost:** at idle, the main menu ran at about 21% Chrome CPU on an M5 Max (55% before this
  session's work), and about 22% in-game. Not re-measured after today's effects (they cost nothing at rest:
  hidden, or a static scar).

## Starting points for the next session (VFX, sound effects, music)

- **Audio today** (`client/src/audio.ts`, `sfx`): everything is synthesized with Web Audio, with no audio files.
  `tone()` (oscillator with glide, vibrato, attack) and `noise()` (filtered noise burst) feed an sfx bus and a
  shared convolver reverb (`impulse()`), with stereo pan from the table position. `begin(name, gap)` rate-limits
  each sound. The "music" is `startAmbient()`: a low pad with a breathing filter and occasional shimmer on its
  own bus (Sound menu: effects and music on/off, volume; saved in localStorage).
- **Sounds added today:** `commander` (swell), `thunk` (commander landing), `rumble`, `collapse`, `sizzle` (the
  lava collapse).
- **Options to raise for music:** a richer generative score (chord progressions per colour, turn/phase-aware
  intensity, a victory/defeat sting), or licensed/recorded tracks as files (the packages would carry them;
  Forge's own `res/music` is excluded from packaging today).
- **VFX candidates:** effects for other big moments (a player winning, extra turns, board wipes, planeswalker
  ultimates), more per-colour spell effects, and the Low-detail paths for anything heavy.

## Work done on 2026-11-17/18 (newest last)

1. **New logo:** the clownfish crest on the start and join screens (`logo-large.webp` / `logo-360.webp`), plus
   app icons.
2. **Priority prompt:** OK reads "Pass Priority", and Forge's duplicate "End Turn" button is hidden.
3. **Bounce lands:**
   - Their "return a land" trigger could be dropped by answering No to a misleading "already played a land, use
     … instead?" question.
   - That question is now only asked for real clicks (`getAbilityToPlay` with a non-null trigger event).
4. **Forge updated** to `d9ae661`. This made Star Trek, the newest Commander-legal set, nearly fully playable.
5. **Hover zoom in dialogs:** the zoom shows above dialogs and the card browser, which leave room for it.
6. **Performance:**
   - Frame-rate governor: Auto is 60 fps while moving and 30 when still.
   - Floor-shader early-outs, shadows on demand, idle particle skip.
   - New **Settings** dialog (main-menu chip, and in-game next to Sound).
7. **One typeface:** Inter and Cinzel removed everywhere, including canvas text on cards.
8. **The Stack:**
   - Twice the size, and kept clear of the prompt (it rides up, then shrinks its cards on short windows).
   - **›** or **S** tucks it into an edge tab, which pulses when something is added.
   - Hovering a stack card shows the zoom on the left.
9. **Token tag:** a "Token" tag on tokens, and a Token chip in the zoom.
10. **Deck import:** lines naming a printing Forge lacks (promo sets, Summer Magic, missing reprints) are retried
    by name instead of being dropped.
11. **Baron Helmut Zemo:**
    - The boast is payable (patch 0001).
    - You're asked after he attacks, and the graveyard opens in the card browser.
    - Copies come only from this activation's exiles (patch 0002).
12. **Build script:** the version fallback picks the newest Forge in the Maven cache.
13. **Start screen build-in/out** (crest, tagline, staggered cards, chip: 1.3 s in, about 0.28 s out).

## Work done on 2026-11-18, evening (newest last)

1. **three.js r170 → r186**, to match the installed skills. `Clock` → `Timer`, `PCFSoftShadowMap` →
   `PCFShadowMap`. Compared side by side with an r170 build: identical apart from noise.
2. **Copies that ceased to exist stayed on the table** (a resolved copied Entomb, a sacrificed copy of Doomsday
   Excruciator from Zemo's boast): tokens missing from every zone now leave whatever their last report said.
   The bridge can still report a resolved copy's zone as Stack while it's on the battlefield; the client no
   longer depends on it, but that bridge quirk itself wasn't fixed.
3. **Menu build-ins** for the game setup screen and its dialogs (deck picker, precon browser, pasted lists,
   gameplans, API key), in the start screen's manner.
4. **The Stack with one item** wraps its text under the card (at least 340px wide) instead of stretching across
   the table.
5. **Commander spotlight:** once a commander's cast is paid for, it rises centre screen for 1.5 s with a
   waterfall of light in its colours and a darkened, tinted fringe, then lands with a thunk, slow-motion beat and
   shake. Any player's commander (it replaces an opponent's cast reveal); off with Effects off.
6. **Commander art on player badges** (inside opponents' medallions, partners split; across your own panel),
   hover for the card.
7. **Pass Turn at the declare attackers step** works: it calls back picked attackers (only when the button says
   "Call Back", never Alpha Strike), confirms no attack, then passes the turn. The Stack panel now sits above
   badges (below dialogs and the zoom).
8. **A losing player's mat collapses into magma** (4 s): cracks, falling plates, flood, cooling into a scar of the
   battlefield's own painted ground with a few molten fissures. The scar stays; the game-over screen waits.
   Reworked once after feedback (pixelated lava, a scar that didn't match the terrain).
9. **The hand is 15% larger** (a full hand spans no wider than before).
10. **Your commander grows in place on hover** instead of opening a duplicate zoom.
11. **Reveals show cards, not text labels:** cards from a hidden hand used the table's face-down copy; face-down
    cards being revealed now show their real face (reveals only, never target choices).
12. **`scripts/package.sh` takes platform names.** All three packages built from `5730641`.

## Open items

- **Zemo, casting copies during combat:** the user expected the copies to be held to normal timing. Casting
  during an ability's resolution ignores card-type timing (same rule as cascade), so this was not changed. Revisit
  only if an official ruling says otherwise.
- **Not verified:**
  - A face-down card being revealed (code path only; no easy dev setup).
  - The Intel and Windows builds on real machines.
  - The commander landing's shake and slow-motion beat, and all the new sounds (still frames can't show them;
    the user tested the build and was happy with it).
  - The Stack tab's pulse when something is added while it's tucked.
  - The token tag's readability from the 4-player view.
  - Performance on Windows.
  - Very small windows (about 750×470): the Stack and the prompt can't both fit; tucking the Stack clears it.
- **Small body text:** Alegreya's x-height is smaller than Inter's, so 13px blurbs (e.g. main-menu card
  descriptions) read a bit small. The Settings hints went to 14px; the user hasn't decided on the rest.
- **Upstream Forge AI:** its look-ahead (`FlatMonteCarloPicker`) logs "rollout failed … using the heuristic
  choice" now and then (seen with Nalia de'Arnise). It falls back safely; report upstream if it becomes frequent.
- **Commander bans and brackets:** up to date with the 2026-12-14 announcements (Forge `da421d4` and patch 0012).
  Next Commander check-in: 2027-03-08.
- **Parked: Tabletalk voices.** The user asked to be reminded to come back to giving Tabletalk players spoken
  voices (plan made 2026-12-02; reminded again 2026-12-16).
- **Design hook:** it flags an "overused font" when Inter appears. Inter is gone now, so it shouldn't fire.
- **Your own panel's commander art** still opens the zoom on hover (useful once the commander is on the
  battlefield); the user may want it to match the in-place hover of the command-zone card.
- **The victory screen reads "You wins"** (the winner's name is "You"); worth a grammar fix.
- **Dev only:** the badges remember every commander seen, so swapping commanders with dev boards shows stale
  ones (real games can't change commanders).
