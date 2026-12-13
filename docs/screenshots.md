# Screenshots

[← README](../README.md)

The full screenshot gallery that used to be in the README, with its captions. The README keeps four of these.

## Screenshots

Live view (`aflt --interactive`) and dashboard (`aflt dashboard`). Walkthrough: [docs/cli-quickstart-loops.md](cli-quickstart-loops.md).

![aflt live view — project retro-rpg-tui, loop running m0-init](images/quickstart-loops/07-live-view-running.png)
*Live view after the Tile Quest RPG start flow creates `retro-rpg-tui`: the loop is running **m0-init** (step 1 of 11), Copilot · Auto. Press `n` to start something new; `d` opens the dashboard (starting it if needed); `M` opens the making-of page.*

![aflt dashboard — star graph of retro-rpg-tui with the live view, every phase completed](images/quickstart-loops/12-dashboard-graph-finished.png)
*Graph view (space `retro-rpg-tui`, a completed Copilot Auto loop on 6 December 2026): the project, its loop master and one node per phase session, colored by Working / Waiting / Idle / Completed / Failed. The live view on top shows the loop finished (37m 46s, 22.9M tokens, 11 runs).*

![aflt dashboard — history timeline, 7d preset](images/dashboard-history.png)
*History view (space `retro-rpg`, 7d preset, side panel hidden): the loop master and its phase sessions with an activity Gantt of completed/failed turn markers. The header's **Space** picker (or `?space=`) chooses which space one `aflt dashboard` shows.*

![aflt dashboard — sessions overview](images/dashboard-sessions.png)
*Sessions overview (space `retro-rpg`): collapsible project/session tree with per-session tokens, plus the stats and sparkline side panel. For a project's usage with Copilot AI credits and dollars see the Copilot Loops shot below.*

![aflt dashboard — Usage view](images/dashboard-usage.png)
*Usage view (fixture data across the fleet root and two spaces): runs, prompt / response / total tokens and duration by project with model rows, the `OTHER` / `own` / `?` / `copilot` / `opencode` markers and the **Cursor Other Models** subtotal. It is the data of `aflt usage`; the Space picker at the top does not filter it. See [model usage](reference/model-usage.md).*

### Herdr panel

![Herdr desktop with the loop-init-retro-rpg-tui Copilot tab and the aflt sessions list](images/quickstart-loops/14-herdr-loop-init.png)

*Herdr desktop during the `retro-rpg-tui` run: the **aflt sessions** list (lower left) shows the space's sessions, and the tab on the right is `loop-init-retro-rpg-tui` — the start-flow step that wrote `.agentfleet/loop.json` and the phase prompts. Interactive `aflt new` / `aflt resume` open sessions as Herdr spaces/tabs; `aflt run` stays headless. Press `o` in the live view to open a session that has a Herdr pane. Herdr's live status (working / waiting / idle) feeds the aflt dashboard.*

Install the panel and layout with `aflt setup --apply --herdr` (or `aflt herdr-templates` and `aflt herdr-app install`), then `herdr-app do layout.switch --name af`. If the panel is already linked to another checkout, inspect `aflt herdr-app status` and use `aflt herdr-app install --force` to replace it (the old link is moved aside as a `.bak-` file). See [Herdr integration](reference/herdr.md) for details.

### Loops: the latest retro-rpg run

A `retro-rpg-tui` loop from the Tile Quest RPG recipe on Copilot Auto (space `retro-rpg-tui`, 6 December 2026, America/New_York): eight phases m0-init through m8-eval plus a live-eval script step and plan-next, 389 AI calls, 600 tool calls, 37.5 minutes of wall time and 11 commits.

![aflt dashboard Loops view: retro-rpg-tui running m0-init, phase tree pending](images/quickstart-loops/09-dashboard-loops-running.png)
*Loops view (`aflt dashboard`, space `retro-rpg-tui`) early in that run: status running, engine Copilot, model Auto, phase m0-init (Scaffold), the plan → develop → evaluate → revise → next pipeline, and the phase tree with later steps still pending. The dashboard is a viewer — loops already run in the background; Start / Resume / Approve / Retry start a runner only if nothing is running it.*

![Making-of page for the completed retro-rpg-tui loop: summary tiles, a colored phase timeline and the per-phase table](images/quickstart-loops/13-making-of-complete.png)
*Making of for the same loop after it finished: 389 AI calls, 600 tool calls, 21.89M input tokens, 186.7k output tokens, 11 commits. This run did not record Copilot AI credits (0 of 389 calls), so no dollar figure is shown.*

![Tile Quest: the wanderer in Brackenford, quest Speak with the elder](images/quickstart-loops/15-tile-quest-town.png)
*The Tile Quest RPG this recipe builds (`npm start`, default `http://127.0.0.1:8812/`): the village of Brackenford, party stats, mini-map and message log.*

### Loops: the tile-dungeon runs

`aflt loop` building the [hello-aflt](../examples/loops/hello-aflt/) tile-dungeon roguelike from scratch (docs-only seed; no game code or HTML). Example run on Cursor `composer-2.5`: every phase passed, eval 85.2 after M5a → 89.9 after three improve rounds.

![aflt dashboard Loops view: hello-aflt completed, phase tree m0–m5a, improve-r1–r3 with eval scores](images/dashboard-loops.png)
*Loops view (`aflt dashboard`, space `scratch-composer`): status, engine/model, Started / Updated in local time, active elapsed time (20m 53s, not the 3 h wall clock since the first run), budget, token rollup, step pipeline, phase tree with eval scores, and the **Making of** button. Stop is grey and disabled because the loop has completed.*

![aflt dashboard Loops view for a Copilot run: tokens, AI credits and dollars](images/dashboard-loops-copilot.png)
*Loops view for the Copilot Claude Sonnet 5.5 run: the row and the Tokens line show recorded AI credits and dollars (6.1M tok · 278.8 credits · $2.79). Older loops without `usageRollupVersion` may note that the stored rollup was double-counted; new runs set the marker and skip that note.*

![aflt dashboard History view: the loop master with one session per phase](images/dashboard-history-loop.png)
*History view (24h preset): the loop master with one session per phase, each with its token count and turn markers.*

![The built game: tile dungeon from a docs-only seed, seed 42](images/tile-dungeon-scratch.png)
*The game the scratch loop built (`?seed=42`): rooms and corridors, fog of war, stats, inventory and message log.*

![Tile Dungeon Hub: switch between local builds from different engines and models](images/tile-dungeon-hub.png)
*Comparing builds: a small local hub (not part of aflt) that lists each run's game repo with its engine, model, last phase and eval score, and launches it on its own port.*

### Making of

`aflt making-of <loop>` (or **Making of** on the Loops tab, `/making-of/<loop>`) shows every AI call, commit, diff and artifact of a loop run, with tokens and, for Copilot, the AI credits and dollars Copilot recorded.

![Making-of page for hello-aflt: summary tiles, phase timeline and per-phase table](images/making-of.png)
*Cursor run: 227 AI steps, 510 tool calls, 9.30M input tokens, 9 commits; Cursor reports no cost, so none is shown.*

![Making-of page for a Copilot Claude Sonnet 5.5 hello-aflt run with AI credits and dollars per phase](images/making-of-copilot-costs.png)
*Copilot run: per-phase AI credits and dollars from Copilot's own usage records (278.8 credits = $2.79 for 104 model calls).*

Regenerate the dashboard shots with `npm run screenshots` (needs Google Chrome, Node ≥20.10, and a dashboard running at `DASHBOARD_URL`, default `http://127.0.0.1:8787/` (one dashboard serves every space, so pass `DASHBOARD_URL='http://127.0.0.1:8787/?space=<name>'`, and turn **Hide dormant** off for completed projects); output in `OUT_DIR`, default `docs/images`). The loop, making-of and game screenshots above were captured the same way (headless Chrome) from live runs; home-directory paths are shown as `~`.
