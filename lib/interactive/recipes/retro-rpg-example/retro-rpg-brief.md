# Tile Quest

A small browser role-playing game you can play in a tab, in the spirit of the
early Apple II tile RPGs (Ultima-era): a top-down world of bold pixel-art
tiles in a limited 6-color palette, a village full of people you can talk to,
retro beeps and jingles, an overview map, a short original story, and a
dungeon beneath it that you must clear to finish the tale.

It should *evoke* the Apple II look, not reproduce its limits. Art is drawn
at a higher native resolution than 280×192, and all text is crisp and easy
to read.

It should feel like a complete tiny adventure with a beginning, a middle, and
an end — not a tech demo with empty rooms, silent villagers, or a quest that
cannot be finished.

All story, names, dialog, and art are original. Do not copy text, maps,
characters, or graphics from Ultima or any other published game.

## How it should feel

You load a page and see a black screen with a retro frame. The canvas renders
at a native resolution (about 960×600, adapted to the window and
devicePixelRatio) rather than a 280×192 image blown up 3×. If it has to be
scaled to fit, use crisp nearest-neighbor scaling, but never a fixed 3× upscale
of a low-res buffer. The left part is the
map view centered on the player; the right column shows the party stats
(HP, gold, food or turns, level/XP, equipped weapon and armor) and a scrolling
message log at the bottom — the classic "map + side panel + log" layout.

Graphics are inspired by Apple II hi-res but at higher resolution:
32×32 tiles (with finer detail and dithering), black background, and only
black, white, green, violet, orange, and blue. Use bold tile glyphs (grass
stipple, brick walls, water waves, trees, doors, stairs, chests); and simple
1–2 frame idle animations (water ripples, torches flicker, monsters bob).
All tiles and sprites are drawn from code or from small pixel arrays in the
repo — no external image downloads.

Movement is one tile per keypress (arrows/WASD). Each action is a turn and
monsters and NPCs act when you do. Command keys follow the old style and are
listed in an on-screen help (`?`): **T**alk, **G**et, **U**se/quaff,
**E**quip, **I**nventory, **L**ook, **K**limb/descend stairs, **D**rop,
**M**ap, **N** sound on/off, **Space** to pass a turn. The log echoes each command ("Talk – direction?").
**I**nventory may also offer a drop action for the selected item.

### Text and readability

The original's blocky text was hard to read, so do not copy it.

- All UI text (side panel, message log, dialog, shop, help, menus, epilogue)
  uses a clean, readable font: either a crisp monospace canvas font at 16 px
  or larger, or a bitmap font at least 8×16 with clear letterforms. Tiles stay
  retro; text should be comfortable to read.
- Text wraps at word boundaries to the width of its panel and never splits a
  word mid-line or overflows a box. Long lines wrap; the message log keeps a
  scrollback (PgUp/PgDn or mouse wheel).
- Wrapping and layout are pure, tested helpers (for example `wrapText(text,
  maxCols)`), with tests for long words, punctuation, and empty lines.
- High contrast: white or light text on black, with a palette accent color for
  speaker names and highlights.

### Sound

Retro sound effects and short jingles are synthesized in the browser with the
Web Audio API (square, triangle, and noise channels). There are no audio file
downloads.

- Effects for footsteps (subtle), bumping a wall, attack hit, miss, monster
  death, player hurt, picking up gold or items, opening a door, stairs,
  drinking a potion, buying, level-up, and a short talk "blip" while dialog
  text appears.
- Short jingles for game start, quest accepted, boss encounter, victory, and
  death.
- Audio starts after the first key press (browser autoplay rules). **N**
  toggles sound on and off, and the setting is remembered in localStorage.
  A volume level is shown in the side panel.
- A pure module maps game events to sound definitions (event name to notes,
  durations, and waveform) so tests can check that every game event has a
  sound and that no sound is longer than about 1.5 s. The Web Audio playback
  layer is thin and separate.

### Overview map

- **M** opens a full-screen overview map of the current level (the village or
  the current dungeon floor). It draws each explored tile as a small colored
  cell, respects fog of war (unexplored areas stay black), and marks the
  player, stairs, the dungeon entrance, and named NPCs in the village. Any key
  closes it. Opening it does not use a turn.
- A small minimap also appears in the side panel.
- The overview is drawn from the same pure map and explored-tile state as the
  main view, with tests showing it never reveals unexplored tiles.

### World

- **Village (surface):** a hand-designed walled town with a few buildings,
  grass, trees, water, a well, and the dungeon entrance. Safe: no hostile
  spawns.
- **Dungeon:** 4–5 procedurally generated floors of rooms and corridors
  below the village, always solvable, with field of view, fog of war, and
  remembered tiles. Deeper floors are harder. The last floor holds the story
  boss and the quest item.
- Stairs and the dungeon entrance stay visible; they never vanish under a
  sprite.

### NPCs and dialog

- At least 6 named villagers with distinct sprites: e.g., an elder
  (quest giver), a merchant (buys/sells), a healer (restores HP for gold),
  a guard, a wanderer who gives a hint, and a child or minstrel for flavor.
- NPCs wander within their area on a seeded schedule and never block the
  only path permanently.
- Talking uses keyword dialog in the old style: the NPC greets you, you type
  a word (NAME, JOB, BYE, and topic words the NPC hints at), and they answer.
  Unknown words get an in-character "I know not of that." Dialog text lives in
  a data module, not inline in rendering code.
- **Dialog must actually work end to end in the browser.** (In the previous
  build, talking to NPCs never worked.) Pressing **T** then a direction, or
  **T** next to a single NPC, opens a dialog panel with the NPC's name and
  greeting. While the panel is open it captures the keyboard: typed letters go
  into a visible input line with a cursor, Backspace edits, Enter submits the
  word, and movement or command keys do not leak into the game. The answer
  appears wrapped in the panel. BYE or Esc closes it and returns control.
  Clicking or tapping the panel focuses it.
- Input handling is a pure, testable input controller (a key event plus the
  current mode gives an action) shared by the browser and tests. Tests drive
  the real input controller with key sequences ("T", direction, "N","A","M",
  "E", Enter, "J","O","B", Enter, "B","Y","E", Enter) for every NPC and assert
  the right replies and that the game returns to map mode.
- Dialog reacts to quest state (before quest, quest active, item found,
  quest complete).
- A shop interface lets you buy potions, a better weapon, and armor with gold
  found in the dungeon.

### Story

An original short quest with clear acts:

1. **Hook.** The village elder tells you something precious was stolen and
   taken below (e.g., the village's lantern/charm) and the well water is
   failing.
2. **Clues.** Talking to villagers reveals hints (the boss's weakness, which
   floor, a key item to buy or find).
3. **Descent.** Floors include story beats: a note or a trapped NPC, a locked
   door that needs a key, a mini-boss.
4. **Climax.** The boss on the final floor guards the quest item.
5. **Resolution.** Return the item to the elder for a victory screen with a
   short epilogue and run stats. You can start a new game without restarting
   the server.

Quest progress is a small explicit state machine in a pure module, so tests
and the bot can inspect it.

### Combat, items, balance

Bump-to-attack melee with hit points, a few monster types per depth tier,
potions, weapons, armor, gold, a bounded inventory, and level-ups from XP.
A full pack never blocks progress: items can be dropped (**D** or from
**I**nventory), and a quest item can always be picked up even when the pack is
full. Death shows a game-over screen and allows restart. Items and gold spawn often
enough that a typical run can afford/find a weapon upgrade before the
mid-dungeon, and the boss is beatable by a prepared player.

The message log is readable (no clipped nonsense) and does not print spurious
messages (e.g., after an auto-pickup followed by a Get key press).

## How it is built

Plain Node.js (18+) and plain browser JavaScript. HTML5 canvas, ES modules,
no runtime npm packages, no bundler, no framework. Game rules (maps, movement,
FOV, monsters, combat, items, NPCs, dialog, shops, quest state, save/restart)
live in pure modules testable from Node without a browser. Rendering (tiles,
palette, sprites, animation, panel layout) is separate and has its own pure
helpers that are testable (for example: every tile id maps to a sprite, every
sprite uses only palette colors, and sprites are 32×32).

All gameplay randomness uses an explicit seeded generator, so the same seed
yields the same dungeon, NPC wandering, and rolls.

A small static server on `127.0.0.1` serves the page and scripts. `/health`
returns 200 `ok`. `npm start` listens on `$PORT` when set, otherwise on the
wizard's dev-server port (the recipe passes it as `--var port=…`, default
8812). The README documents both: `npm start` for the default port and
`PORT=<n> npm start` to override (for example `PORT=0` for an ephemeral port in
tests). Tests use `node:test`, are fast and deterministic, and never bind a
fixed port; include a one-line smoke test that starts the server with `PORT=0`
and requests `/health` (expect 200 `ok`).

## Milestones

Implement in this order. Each build milestone adds tests for what it built and
keeps earlier tests passing. Build milestones are numbered **0–7** and match the
loop phase ids `m0-init` … `m7-story` (see *The loop that builds it*).

0. **Scaffold** (`m0-init`). Server, page with canvas, client entry, smoke test,
   README with how to start and test (including `$PORT` and the default port).
   No gameplay yet.
1. **Palette, tiles, text, and layout** (`m1-art`). Apple II–inspired 6-color
   palette module, a 32×32 tile/sprite atlas drawn from code, a native-resolution
   canvas (no fixed 3× upscale), a readable UI font and a tested word-wrap
   helper, the map view + side panel + log layout with scrollback, tile
   animation frames, and tests that validate the atlas (size, palette-only
   colors, every tile id covered) and the text wrapping.
2. **Village and movement** (`m2-village`). Seeded RNG, pure game-state module,
   the hand-made village map, keyboard movement with wall/water feedback, the
   command keys and help screen, and headless movement tests.
3. **NPCs and dialog** (`m3-npcs`). NPC data, sprites, seeded wandering, the pure
   input controller and dialog mode with a typed-word input line, merchant shop
   and healer, quest-state-aware lines, and tests that drive real key sequences
   through the input controller for every NPC (open, NAME, JOB, a topic word,
   an unknown word, BYE) plus shop transactions and NPC movement rules.
   Verify in the browser that talking works before calling this done.
4. **Dungeon and sight** (`m4-dungeon`). Procedural floors that are always
   solvable, stairs between village and floors, FOV with occlusion, fog of war,
   and connectivity tests across ~50 seeds.
5. **Monsters, combat, items, depth** (`m5-combat`). Monster types by depth,
   bump combat, XP/levels, potions/weapons/armor/gold, inventory with drop,
   scaling difficulty, death and restart, with headless tests.
6. **Sound and overview map** (`m6-sound`). The Web Audio sound module with an
   event-to-sound table, effects, jingles, the N mute toggle and localStorage,
   the M overview map and side-panel minimap, with tests for event coverage,
   sound lengths, and the overview respecting fog of war.
7. **Story and ending** (`m7-story`). Quest state machine, story beats on floors
   (note, key/locked door, mini-boss), final boss with the quest item, return to
   the elder, victory screen and epilogue, with tests that a scripted
   playthrough can reach every quest state.

### Eval and improve (not a build milestone)

After build milestones **m0-init** through **m7-story** (with **eval-spec**
after m0, then m1–m7, then the **eval** harness): a headless bot and scorer that play seeded runs
without a UI, talk to the quest giver, shop, descend, fight, and try to
finish the quest, writing a score history. Then at most three improvement
rounds, stopping on plateau, regression after a revert, a high enough
score, or the round cap. This work is the eval milestone, live-eval when
required, and `plan-next` — not an `m8-*` build phase.

## Eval (how we know it is good)

The eval (`node scripts/eval/eval.js --json`) prints machine-readable JSON
`{overall, tiers, probes, weakest}` and with `--write` appends
`eval/history.jsonl`. Suggested weights:

- crash-free: 0.20
- solvability (every floor and the village connected; quest completable): 0.15
- story progress (average quest stage reached by the bot; target: most runs
  reach the boss floor, some finish): 0.20
- NPC/dialog integrity (every NPC reachable, has NAME/JOB/BYE, quest-state
  lines exist for each stage, shop works, and the bot talks through the real
  input controller rather than calling dialog data directly): 0.10
- depth reached (target around 3.5 of 5): 0.10
- survival (turns survived): 0.10
- balance sanity (bot makes progress, items/gold exist, early floors not
  hopeless, boss beatable by a prepared bot): 0.10
- art and presentation integrity (palette-only colors, 32×32 sprites, all
  tiles covered, every game event has a sound, text wrap never overflows a
  panel): 0.05

The scorer must not be weakened to raise the number. A first eval in the 70s
or 80s is fine; improvement rounds should raise it, not rewrite the scorer.

## The loop that builds it

The first agent (the kickoff) does **not** build the game. It writes the spec,
the milestone prompts, the check/eval scripts, and the aflt loop file, then
validates the loop and stops for a human review.

The loop it writes must:

- Use the engine chosen in the wizard (default Copilot). Put that engine on
  the loop definition (`"engine"`). Do not hardcode a different engine that
  contradicts the wizard choice.
- Give every phase a real check that can fail (the test suite, the eval, or a
  structural check). Never `true` / `exit 0` / `echo ok`.
- Commit locally after each passed build phase. Never push. Never merge unless
  a human asks.
- **Exactly one build phase per build milestone (0–7) above:** eight build
  phases, no combining milestones. Give each phase the id from that milestone
  (`m0-init`, `m1-art`, `m2-village`, `m3-npcs`, `m4-dungeon`, `m5-combat`,
  `m6-sound`, `m7-story`). Use lowercase and hyphens, and name the milestone
  prompt files the same way. Also set a short human `title` on each phase
  (distinct from the id), for example `"NPCs and dialog"` or `"Village map"` —
  shown in the dashboard and `aflt loop status` as `m3-npcs · NPCs and dialog`.
  After m0, **eval-spec** (fixtures from this brief only, before m1), then
  feature milestones m1–m7, then **eval** (harness against locked fixtures),
  live-eval when required, then `plan-next`. eval-spec / eval / live-eval /
  plan-next are not build phases; *Eval and improve* in the brief is not
  milestone 8.
- End with a `plan-next` phase so later improvement rounds are planned from
  the live eval, not hard-coded forever.
- For unattended runs, auto-approve planned rounds
  (`plannedPhaseGate: "none"`). Use `"approve"` only when a human should release
  each plan-next round with `aflt loop approve` (dashboard banner + notify
  `loop.gate.waiting`).
- **Required** protected paths (not optional examples): loop-level
  `"protected": { "paths": [".agentfleet/**", "eval/fixtures/**", "scripts/eval/**"], "fromPhase": "eval", "pathFromPhase": { "eval/fixtures/**": "eval-spec", "scripts/eval/**": "eval", ".agentfleet/**": "eval-spec" } }`
  so later agents cannot quietly edit the plan, fixtures, or checks.
- Put **`"gate": "approve"`** on the first feature milestone after eval-spec.
- eval-spec may set a **different `model`** than feature builds when you want
  another model family to author fixtures.
- Tell every agent prompt: do not switch to plan mode; never use `pkill`,
  `killall`, or pattern-matched kills; only stop exact PIDs that session
  started, with SIGTERM; do not push.

## Done means

- `npm test` passes, fast and deterministic, with no fixed ports.
- `npm start` serves the game; `/health` returns 200 `ok`; the index page has
  a canvas.
- In a browser you can: walk the village, talk to every NPC by typing keywords
  in the dialog panel, open the overview map, hear sounds and mute them, buy
  from the merchant, heal at the healer, enter the dungeon, fight through
  floors with FOV/fog of war, defeat the boss, return the quest item, and see
  the victory epilogue — or die and restart without restarting the server.
- The art uses only the 6-color palette at 32×32 per tile, with simple
  animation, at native resolution (not a 3× upscale). All text is readable and
  wraps cleanly at word boundaries.
- The eval runs headless and reports all tiers; history is appended with
  `--write`.