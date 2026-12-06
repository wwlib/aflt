# aflti redesign spec

Status: approved by Andrew 2026-12-05; implementation on branch feat/aflti-redesign.
Base: `origin/main` at `76436d9`. aflti here means the interactive UI that ships inside aflt
(today: `aflt --interactive`, the Wizard tab, and `aflt wizard`).

The goal: keep every feature, replace the flow. Starting a loop becomes a short prompt
conversation in the normal terminal (like `npm create vite` or `gh repo create`). Watching and
steering becomes one live screen (like lazygit or k9s). aflt does all the work; the dashboard
only views and sends the same signals.

## 1. Feature inventory (keep all of these)

Sources: `lib/interactive/index.js`, `keys.js`, `ui.js`, `viewmodel.js`, `alerts.js`,
`actions.js`, `lib/interactive/wizard/*`, `docs/interactive-tui.md`, `docs/wizard-recipes.md`.

| Feature today | Where today | Where it goes |
|---|---|---|
| Launch, TTY guard, named space, `--space` | `index.js` `run()`, `args.js` | unchanged |
| Optional UI deps with install hint | `blessed-load.js` | same pattern, new deps (section 8) |
| Session list sorted by state, detail (prompt, last reply, log tail, follow) | Fleet view, `viewmodel.js`, `logtail.js` | live view, "Other sessions" group |
| Loop list (name, status, phase) | Loops view (read-only in the TUI today) | live view, with actions |
| Alerts: session finished/failed, loop needs help; ack `a`, clear `A` | Alerts view, `alerts.js` | inline badges + "needs you" count, `!` jumps |
| Bell / highlight / alert-count toggles `b` `h` `H` | `keys.js` | help screen settings |
| Open in Herdr `o`, resume `r`, send message `m`, stop `x`, confirm `y`/`n` | `keys.js`, `actions.js` | live view keys (section 4) |
| New headless run from `$EDITOR` `n` | `index.js` `startNewRunForm` | `n` asks "loop from recipe / one-off task" |
| Refresh `R`, view switch `Tab` `1`-`4` `w`, help `?`, quit `q`/Ctrl-C | `keys.js` | live updates (no refresh), one screen, `?`, `q` |
| Recipe picker: built-in + `$AGENTFLEET_HOME/recipes/` + `~/.agentfleet/recipes/` | `wizard/loader.js` | start flow question 1 |
| Variables with defaults and validation (path, string, engine, model, choice, bool, tokenBudget, budgetLimit, port) | `wizard/vars.js`, `schema.js` | summary screen; only model is asked |
| Resume saved wizard progress | `wizard/state.js`, `machine.js` | start flow detects unfinished setup |
| Step kinds: edit-file, command, aflt, config-edit, review-gate, choice, ensure-dashboard | `wizard/controller.js` | headless recipe executor (section 9) |
| Commit confirm; never `git push` unless `allowPush` | `machine.js` `needsCommitConfirm`, `refusesGitPush` | summary line "local commits, never pushes"; push rule unchanged |
| Retry / skip / abort a failed step, cancel child `x`, Ctrl-C sends SIGTERM | `tui-model.js`, `runner.js` | failure prompt in start flow |
| Non-TTY: `aflt wizard --list`, `<recipe> --dry-run --print --json`, `--set k=v` | `wizard/cli.js` | unchanged |
| Loop actions: approve, pause, resume, stop, retry phase, raise/remove limit, continue, making-of | CLI `aflt loop …`, dashboard only | live view keys |
| Loop diagnosis with plain reason + next steps | `lib/loop-diagnose.js` | the only status source for problems |
| Usage / cost so far | `loop.js` `summarizeLoopState`, `costSoFar` | detail pane |
| Dashboard (optional viewer, making-of pages) | `aflt dashboard --serve` | `d` opens it if running; never required |

## 2. Problems with the current flow

**It is a form generator, not a flow.** Every recipe variable becomes a field and every recipe
step becomes a row the user must run by hand. `quick-example` has 11 variables and 11 steps
(`lib/interactive/recipes/quick-example/recipe.json`); retro-rpg-example has 12 and 11. The step
pane runs one step per `r` (`tui-model.js` `reduceWizardKey`, phase `steps`). Nothing in
neo-blessed pushes back on this: each new recipe need became one more step kind or field.

**"A million steps to set the model."** Only the model needed to change, yet the user walks the
form (`j` x4), opens a picker, leaves the form with `r` (not Enter), then runs 11 steps: an
`$EDITOR` session (`edit-file`), two commit confirms, a 4-5 item checklist ticked one by one with
`Space`/`j` (`review-gate`), and a final choice (section 5 counts it).

**Two model questions.** There are two model values: the engine model and a separate "Loop
model" (polish `loopModel`, "follows Model", `controller.js` lines 134-139), and a later
config-edit step (`pin-engine`, "Pin engine/model/allowAll") rewrites `defaultModel` after the
form. Underneath there is only one: `loop init --model` sets both build and planning models
(`lib/loop-init.js` `resolveModels`, lines 80-84). There must be one model question.

**Stuck on the model screen.** Most likely cause: choosing the "Other (type a model id)" row and
typing a rejected id only flashes the error in the status bar (`tui.js` `set-model-free`), so
the picker looks unchanged; and `j`/`k` on the form clears `modelMode` (`tui.js` line 144), so
the picker closes under the user. On top of that, `Enter` on the model row reopens the picker
(`tui-model.js` lines 228-231) and leaving the form is `r`, not `Enter`.

**Invalid model ids, silently replaced.** `claude-opus-5.5` is in
`lib/interactive/wizard/models.js` `FALLBACK_MODELS.cursor` (and both recipes' `models.cursor`).
Cursor ids use dashes and an effort suffix (`claude-opus-5-5-high`); dotted names such as
`claude-opus-5.5` are Copilot's. `validateModelId` checks only the format, so an unvalidated
id reached the engine and the run silently fell back to `auto`, which picked GPT-6 Luna. The
user never learned their choice was ignored.

**Jargon on screen.** Step titles "Pin engine/model/allowAll", "Pin plannedPhaseGate + engine +
budgets", "Start dashboard scheduler"; choice label "Dashboard scheduler: aflt loop start
(unattended)"; variable labels "Approvals / plannedPhaseGate", "Phase budget (maxPhases)";
dashboard space picker reports scheduler state (`schedulerBySpace`, `schedulerAttached` in
`lib/dashboard.js`).

**Repeated, unactionable warnings.** The same budget warning is produced in two places
(`lib/loop.js` `validateDefinition` lines 2184-2187, `lib/loop-init.js` `checkLoopPolicy` lines
501-503) and printed by every command a recipe runs: `loop init --dry-run`, `loop init`,
`loop validate`, `loop run --dry-run`, `loop start` (`startFromFile` writes `WARNING:` straight to
stderr, `lib/loop.js` lines 7120-7126). The maxPhases warning prints on every run, including
when the user chose unlimited: the recipe removes the field (`patchTypes: numberOrUnset`) and
the check treats "absent" as "forgot".

**Enter on a done step silently re-runs `loop start`.** When every step is done,
`firstActionableStepIndex` parks on the last step (`machine.js` lines 82-90), a `choice`, and
`Enter` on a choice always runs it again (`tui-model.js` lines 255-259). That produced duplicate
loop-init sessions and the repeated `loop "…" registered active (status=pending)` line
(`bin/af.js` line 9239). Polish added an "Already started" guard; the step list stays.

**The step list says "done" while nothing runs.** Rows show internal step ids, the step kind,
and the cwd, and mark the start step "✓ done" while the loop is still `pending`.

**A resumed wizard brings back stale answers.** Resuming merges saved values from
`~/.agentfleet/wizard-state/` over the form (`controller.js` `startSteps`, lines 88-90), so a
model or path from an old attempt wins over what the user just picked.

**After start: no idea if anything is running.** `aflt loop start` only marks the loop active for
the dashboard's in-process scheduler (`lib/loop-scheduler.js`). With no dashboard, nothing ever
runs, and status says `pending` forever. Worse, `deriveLoopRootDisplayState` maps `pending` to
`working` even with no runner (`lib/display-state.js` line 97), so the dashboard shows the loop
container node (e.g. `loop-<name>`) green and running, though it never runs; only phase sessions
run. `diagnoseLoop` returns nothing for `pending` (`lib/loop-diagnose.js` lines
368-371), so no screen offers a fix. The dashboard is load-bearing: recipes need an
`ensure-dashboard` step (`lib/dashboard-ensure.js`), and `requestApprove` / `requestResume` only
flip `active` for its scheduler.

**A check contradicts its own recipe.** retro-rpg-example asks for phase ids like `m0-init`, but
`phaseCount` only counts ids matching `/^m\d+$/` (`wizard/checks.js` line 112), so the review gate
fails and needs a `y` override.

**No visible key help; unreadable colors.** Fleet view's status bar shows counts
(`W:0 ?:0 I:0 …`), not keys; help is behind `?`. In the wizard the help line is long and cut off
in a 3-row bar. `ui.js` uses `bg: 'blue'` for the header and selection, which Herdr's palette
renders dark-on-dark.

**Why it ended up here.** neo-blessed gives boxes, not flows: every question became a pane and
every action a key. Layout math lives in our code (`wizard/layout.js`) and input quirks leak in
(`keys.js` drops a duplicate Enter). The polish worktree cut the start to 4 keys but kept the
step list, the step machine, and the dashboard dependency, which is why this spec replaces it.

## 3. New information architecture

Three parts. All three call aflt's library; none owns a runner.

### 3a. Start flow (`aflt wizard [recipe]` on a TTY; `n` in the live view)

Runs in the normal terminal scrollback, not full screen: (1) recipe, skipped when given as an
argument; (2) model, one question, list from the engine (section 6); (3) summary of every other
setting as a filled-in default, then Start / Change a setting / Cancel; (4) progress lines while
aflt runs the recipe steps itself, no per-step keys; (5) handoff to the live view with the new
loop selected.

Extra questions appear only when a default cannot work (folder exists, engine not installed).
Brief, approvals, tool permission, limits, folder, and engine live under "Change a setting".

### 3b. Live view (`aflt --interactive`)

One full screen: list on the left (loops with their phases, then other sessions), detail on the
right, footer with the keys valid for the selected row, refreshed by the existing collector
worker. Status words follow section 7. Loop rows show loop status; only phase rows are agents.

### 3c. Signals (approve and friends)

Every action is a library call that writes loop state under `$AGENTFLEET_HOME/loops/<name>/` and,
when work should continue, makes sure a runner process exists.

| Signal | Library today | Then |
|---|---|---|
| approve | `loop.requestApprove` | ensure runner |
| pause | `loop.requestPause` (runner yields between steps) | none |
| resume / start again | `loop.requestResume` | ensure runner |
| stop | `loop.requestStop` (SIGTERM to lock pid) | none |
| retry phase | `loop.retryPhase` | ensure runner |
| raise / remove limit | `loop.updateLoopBudget` | ensure runner |
| change model | new `loop.updateLoopModel`, same shape as `updateLoopBudget` | applies next phase |
| message an agent | `session-control.sendSessionMessage` | unchanged |

"Ensure runner" is one new helper, `ensureLoopRunner(name, { home })`: if the loop lock has a live
pid, do nothing; otherwise start a detached `aflt loop resume <name>` logging to
`<home>/logs/loop-<name>.log` (today's `spawnLoopResume` in `lib/loop-space-runner.js`, moved out
of the dashboard path). The CLI, aflti, and the dashboard share these functions; the dashboard
calls the CLI (`aflt loop approve <name> --json`), hosts no scheduler, and the runner never
learns it exists. `d` opens the dashboard only if one is already serving.

## 4. Screens

Mockups are 80-ish columns. Model ids shown are examples of each engine's real format.

**4.1 Start: recipe**

```
┌  aflt · start a loop
│
◆  Which recipe?
│  ● Quick CLI example        few phases, a couple of minutes
│  ○ Tile Quest RPG example   longer; story, art, 8 milestones
│  ○ Your recipes…            ~/.agentfleet/recipes (0 found)
└  ↑/↓ move · enter choose · ctrl-c cancel
```

**4.2 Start: model** (list fetched while 4.1 was on screen)

```
◇  Which recipe?  Quick CLI example
◆  Which model?   Cursor · live list from cursor-agent
│  ● Auto (default)                 auto
│  ○ Claude Opus 5.5 High           claude-opus-5-5-high
│  ○ Claude Sonnet 5.5 High         claude-sonnet-5-5-high
│  ○ Composer 2.5                   composer-2.5
│  ○ All 38 Cursor models…
│  ○ Use Copilot or OpenCode instead…
└  ↑/↓ move · type to filter · enter choose · esc back
```

**4.3 Start: summary and confirm**

```
◇  Which model?   Claude Opus 5.5 High (Cursor)
│  Ready to start "quick-cli"
│    Folder      ~/aflt-projects/quick-cli (new)
│    AI          Cursor · Claude Opus 5.5 High
│    Approvals   Never stops to ask you
│    Tools       Agents run commands without asking each time
│    Limits      None; stops when the plan is done
│    Git         Makes local commits; never pushes
│    Brief       ~/aflt-projects/quick-example-brief.md (bundled copy)
│    Keeps running in the background if you close this window.
│
◆  Start?
│  ● Start
│  ○ Change a setting…
│  ○ Cancel
└  enter choose · ↑/↓ move · esc back
```

"Change a setting…" lists the rows above; each opens one prompt and returns here (Approvals:
"Never stops to ask you" / "Asks before each new planned step"; Limits: none / hours / agent
runs / tokens). "Start anyway" in the failure prompt below is not offered when a safety check
fails (push allowed, protected paths missing).

**4.4 Start: progress and handoff**

```
◇  Starting quick-cli
│
◇  Created project folder                              2s
◇  Saved starting docs (local commit)                  1s
◒  Writing the plan from the brief…                1m 12s   AI; usually 1-4 min
◇  Checked the plan: 2 build steps, tests, planning step
◇  Saved the loop (local commit)
◇  Loop is running in the background
│
└  Opening the live view. Press q there to leave; the loop keeps running.
```

If a step fails:

```
▲  Checking the plan found a problem
│  The brief asks for 2 build steps; the plan has 3.
│
◆  What now?
│  ● Write the plan again (AI, 1-4 min)
│  ○ Start anyway
│  ○ Open the plan in your editor
│  ○ Show the full log
│  ○ Stop here (run aflt wizard again to pick up from this step)
└  enter choose · ↑/↓ move
```

If the folder already exists, one question replaces the summary: "quick-cli already exists (its
loop is running). Watch it / Start a new one as quick-cli-2 / Cancel".

**4.5 Live view: list and detail**

```
 aflt · project quick-cli                         1 needs you · updated 14:12:31
┌ Loops ───────────────────────────┐┌ quick-cli ───────────────────────────────┐
│▸ quick-cli      loop · running   ││ Running · step 2 of 5 · m1-count         │
│    m0-init      finished   3m    ││ Started 14:00 · 12m so far               │
│  ● m1-count     running    1m    ││ AI: Cursor · Claude Opus 5.5 High        │
│    eval         not started      ││ Limits: none · 41k tokens · 6 runs       │
│    plan-next    not started      ││                                          │
│▸ quick-cli-2    loop · waiting ! ││ Now: m1-count, writing tests (try 1)     │
│ Other sessions                   ││ Last: m0-init passed (npm test 12/12)    │
│    doc-bot      idle             ││                                          │
│                                  ││ Recent                                   │
│                                  ││  14:12 m1-count started                  │
│                                  ││  14:11 m0-init passed                    │
└──────────────────────────────────┘└──────────────────────────────────────────┘
 ↑↓ move  enter fold  p pause  x stop  m model  l log  n new  ? help  q quit
```

Only phase rows (`m1-count`) can show the running dot. Loop rows read "loop · <status>" and never
get Herdr, send, or resume-in-Herdr keys (they already refuse: `loop-container.js`).

**4.6 Waiting for you (approval)**

```
┌ quick-cli-2 ──────────────────────────────────────────┐
│ WAITING FOR YOU                                        │
│ m1-count finished. Before starting m2-json the loop    │
│ wants your OK.                                         │
│ Cost so far: 182k tokens · 34 Copilot credits ($0.34)  │
│ Next step: "Add --json output, with tests"             │
│                                                        │
│   a  approve and continue                              │
│   x  stop the loop                                     │
│   l  read the log first                                │
└────────────────────────────────────────────────────────┘
 a approve  x stop  l log  ↑↓ move  ? help  q quit
```

`a` calls `requestApprove` then `ensureLoopRunner`. The footer flash reads "Approved. Running
m2-json." Nothing else to press.

**4.7 Change model (`m` on a loop)**

```
┌ Model for quick-cli ────────────────────────────────────┐
│ Applies from the next step (eval). Current: Auto.        │
│ Cursor · live list (38) · filter: opus_                  │
│ ▸ Claude Opus 5.5 High        claude-opus-5-5-high       │
│   Claude Opus 5.5 Max         claude-opus-5-5-max        │
└──────────────────────────────────────────────────────────┘
 type to filter  ↑↓ move  enter use  esc cancel
```

**4.8 Logs (`l`)**

```
 Log · m1-count (Cursor) · following                         ~/…/runs/3f9a/output.log
 [14:11:58] reading SPEC.md
 [14:12:03] writing test/count.test.js
 [14:12:09] npm test → 14 passed
 esc back  F follow on/off  ↑↓ PgUp PgDn scroll  g/G top/bottom
```

On a loop row, `l` shows the runner log (`<home>/logs/loop-<name>.log`), where raw `WARNING:`
lines and stack traces live. This is the only place raw output appears.

**4.9 Help (`?`)**

```
┌ Keys ────────────────────────────────────────────────────────────┐
│ Move       ↑↓ or j/k · enter fold/unfold · ! next needing you      │
│ Loops      a approve · p pause · r resume · x stop · m model       │
│            f do the suggested fix · l log · d dashboard if running │
│            c continue a finished loop · M making-of page           │
│ Sessions   o open in Herdr · r resume in Herdr · s send message    │
│            x stop · l log                                          │
│ Anywhere   n new loop or task · P switch project · ? help · q quit │
│ Settings   b bell on/off · h highlight rows needing you            │
└──────────────────────────────────────────────────────────────────┘
 esc close
```

**4.10 Empty states**

No projects: "No projects yet. Press n to start a loop from a recipe." An empty project: "Nothing
has run in quick-cli yet. Press n to start a loop." A failed status read: "Can't read status
right now (l for details)" in the header. The footer still lists `n`, `P`, `?`, `q`.

**4.11 Problem treatment (plain, deduped, actionable)**

```
┌ quick-cli ──────────────────────────────────────────────┐
│ NOT RUNNING                                              │
│ The loop is set up, but no process is working on it.     │
│   f  start it now                                        │
│                                                          │
│ Notes (2)                                                │
│  · Copilot model claude-opus-5.5 wasn't available; m0    │
│    used Auto instead.                              (x3)  │
│  · No time or run limit is set. That's what you chose.   │
└──────────────────────────────────────────────────────────┘
 f start it now  l log  m model  ? help  q quit
```

One headline per loop, from `loop-diagnose`. Its first `nextSteps` entry is bound to `f`. Notes
are deduped by code and counted. A note about a choice the user made is shown once, worded as
confirmation, or not at all.

## 5. Keypress count: recipe, defaults, change only the model

Before (main `76436d9`, `quick-example`, fastest path, reconstructed from `tui-model.js`):

| Stage | Keys | Count |
|---|---|---|
| Pick recipe | `Enter` | 1 |
| Reach model field | `j` `j` `j` `j` | 4 |
| Open list, move, accept | `Enter` `j` `Enter` | 3 |
| Leave form | `r` | 1 |
| Run 9 plain steps | `r` x9 (one opens `$EDITOR`, which you must quit) | 9 |
| Two commit confirms | `y` `y` | 2 |
| Review checklist (4 items) + run checks | `Space` `j` x3 + `Space` + `r` | 8 |
| Final choice | `Enter` | 1 |
| Total | | 29 |

Plus quitting the editor (`:q` Enter in vi) and a `y` override when a check fails (likely on
retro-rpg-example, section 2). The polish worktree's script, run in baseline mode against this
checkout's `lib/` with a fake runner, counts about 38 for quick-example and 40 for
retro-rpg-example because it walks every field. The polish defaults-first flow measures 4 with
the same script; the new flow matches that without the step list or the dashboard.

After:

| Stage | Keys | Count |
|---|---|---|
| Pick recipe (skip with `aflt wizard quick-example`) | `Enter` | 1 (0) |
| Model: second item in the list | `↓` `Enter` | 2 |
| Start | `Enter` | 1 |
| Handoff to live view | automatic | 0 |
| Total | | 4 (3) |

Any of the first three suggestions costs at most 5. Typing a filter ("opus high") then `Enter`
costs 3 plus typing. A test drives the start flow's pure step function with these keys and fails
above 5 (section 9, PR 5).

## 6. Model picking per engine

One module, `lib/engine-models.js` (salvaged from the polish worktree):
`listModels(engine) -> { source: 'live'|'cache'|'builtin', models: [{ id, name, note }] }` and
`checkModel(engine, id) -> { ok, message, checked }`.

**Cursor.** Run `cursor-agent models` (fall back to `--list-models`), parse lines
`<id> - <Readable Name> (default)` (`parseCursorModelsOutput`), 8 s timeout, honor
`AGENTFLEET_CURSOR_BIN`. Cache 24 h at `~/.agentfleet/cache/models-cursor.json` (machine-level).
Fetch when the start flow opens. Offline: use the cache; with none, offer only `auto` ("Couldn't
reach cursor-agent; only Auto is known to work."). Delete `FALLBACK_MODELS.cursor` and the
recipes' `models.cursor`. Default: `auto` (matches `DEFAULT_MODELS` in `lib/loop-init.js`).

**Copilot.** No list command to rely on (check `copilot --help` at implementation time; use one if
it exists). Keep a small curated list with friendly names and Copilot's dotted ids (`auto`,
`claude-opus-5.5`, `claude-sonnet-5.5`, `claude-opus-4.6`, `gpt-5.2`). For anything but `auto`,
run one cheap probe (`copilot --model <id> -p ping`, short timeout) and match `Model "<id>" is
not available` (as `lib/copilot.js` `unavailableModelFromOutput` does). Cache per process. On
failure: "Copilot says claude-opus-5.5 isn't available on your plan. Pick another." Skipped in
tests (`AGENTFLEET_TEST=1`).

**OpenCode.** `opencode models` if it parses; else `auto`.

**Matching and labels.** Filter by `normalizeLoose` (lowercase, strip non-alphanumerics) over
id and name, so "opus 5.5 high" finds `claude-opus-5-5-high` on Cursor and `claude-opus-5.5` on
Copilot. One match plus Enter picks it. A Copilot-style id typed for Cursor gets "Did you mean
claude-opus-5-5-high?" instead of being saved. Show the engine's own readable name first and the
id dimmed beside it. Never save an id the engine did not list or accept.

**One model value.** The answer is written to the space `config.json` `defaultModel`, passed as
`aflt loop init --model <id>` (covers build and planning, `resolveModels`), and set as loop.json
`model`. No "loop model" field. Per-phase `model` stays possible in loop.json for experts, not in
the UI.

**Changing it later.** `m` in the live view and new `aflt loop model <name> <id>` call
`updateLoopModel`, built like `updateLoopBudget` (state, snapshot, definitions copy, project
loop.json). Add `model` to `AFLT_MANAGED_LOOP_JSON_FIELDS` in `lib/protected-paths.js` (line
219, today `['budget']`) so the edit does not trip the protected-path check. Takes effect at the
next phase. A test must prove the runner rereads the model between phases.

## 7. Status and warning language

**Glossary (the only status words on the main UI).**

| Internal | Shown |
|---|---|
| loop `running`, live runner | running |
| loop `pending`, live runner | starting |
| loop `pending`/`running`, no live runner | not running (f: start it now) |
| loop `waiting` or `gate.waiting` | waiting for you (approval) |
| loop `needs_human` | waiting for you (needs help) |
| loop `paused` / `stopped` | paused / stopped |
| loop `completed` / `failed` | finished / failed |
| session working / waiting / idle | running / waiting for you / idle |
| session completed / failed | finished / failed |
| phase not reached | not started |
| `plan-next` phase | planning next steps |
| space | project |

Never on the main UI: pending, active, pin, gate, scheduler, scheduling, lease, space dashboard,
plannedPhaseGate, allowAll, maxPhases, maxRuns, maxHours, maxTokens, runner lock, kickoff,
config-edit, review gate, loop container. They may appear in `l` logs, `--json`, and docs.

**Rules.**

1. One status source. Loop status and problems come from `loop.statusReport` +
   `loop-diagnose.diagnoseLoop`, the same data the CLI and dashboard read. aflti only translates.
   Add a `not-running` diagnosis kind (status `pending`/`running`, lock not alive) with next step
   "Start it now" (`ensureLoopRunner`). Today `diagnoseLoop` returns null there.
2. The loop container is never an agent. `deriveLoopRootDisplayState` must not return
   `working` for a loop without a live runner (`lib/display-state.js` line 97). Loop rows show
   loop words; only phase sessions show running.
3. Library code does not print when called from aflti. `validateFile`, `startFromFile`, and
   `loop init` return `{ code, message, field? }` warnings and take `quiet: true` (`lib/loop.js`
   7120-7126 and the other `WARNING:` writes). The CLI prints each code once per command.
4. Dedupe by code across the start flow and per loop in the live view; show a count. A model
   substitution is always a visible note, never silent.
5. Respect choices. Recipes write `"unlimited"` (`optionalBudgetCap` reads it as no cap); there
   is no maxPhases warning when the user chose unlimited (the polish change, PR 3).
6. No repeated registration lines. `aflt loop start` prints one line ("Loop quick-cli is running
   in the background. Watch it: aflt --interactive"); on a running loop, "already running".
7. Every problem has a key. The first diagnosis next step is `f`; others are listed with keys.
   If none applies, say what aflt is doing about it ("Will retry m1-count, try 2 of 3").
8. Raw output only behind `l`.
9. Colors: terminal default fg/bg, no background colors, selection in inverse video; color only
   the status word and dot (green running, yellow waiting, red failed, dim idle); honor `NO_COLOR`.

## 8. Library recommendation

| Option | Start flow fit | Live view fit | Notes |
|---|---|---|---|
| Keep neo-blessed for both | poor: no prompt primitive, full screen | ok | unmaintained fork; duplicate key events (`keys.js`); manual layout math; weak on Windows; current color problems |
| Hand-rolled ANSI, zero deps | ok with effort | ok with effort | we would own raw mode, resize, Unicode width, alt screen, and tests for all of it |
| @clack/prompts + Ink | good: the `create vite` look out of the box | good: flexbox list/detail/footer, resize handled | two deps, React for Ink, ESM loading |
| @clack/prompts + slimmed neo-blessed | good | ok | keeps an aging dep and its quirks for the screen that matters most |

**Recommendation: @clack/prompts for the start flow, Ink for the live view.**

- Fit: clack is the prompt-then-get-out-of-the-way style the brief pointed at; Ink's flexbox
  makes the lazygit layout ~3 components. Both are maintained; neo-blessed `^0.2.0` is an old fork.
- Existing code: pure parts stay (collector worker, `viewmodel.js`, `alerts.js`, `logtail.js`,
  `actions.js`, wizard `loader`/`vars`/`resolve`/`checks`/`config-edit`/`machine`/`state`/
  `runner`); the neo-blessed view layer goes (`ui.js`, `wizard/tui.js`, `tui-model.js`,
  `panes.js`, `layout.js`, `view.js`). Both write plain ANSI and read well in Herdr with rule 7.9.
- Testability: the start flow is a pure module (recipe + answers -> summary rows and step plan)
  with clack injected; the live view uses `ink-testing-library` for frame, key, jargon tests.
- Packaging: both stay `optionalDependencies` loaded only by aflti (core aflt keeps zero runtime
  deps; missing deps print an install hint). Ink is ESM-only: `await import('ink')` from CommonJS
  and `React.createElement`, no build step; same for clack if needed. Node >= 20.10 covers both.

One seam: the clack flow ends by calling the live view's `run({ select: loopName })`; `n` in the
live view unmounts Ink, runs the clack flow, then remounts.

## 9. Migration plan

Small PRs, each with tests, each shippable. Order matters: aflt must run loops itself before the
start flow stops depending on the dashboard, and before the dashboard scheduler goes away.

**PR 1: Status truth (library only).** Add the `not-running` kind to `lib/loop-diagnose.js`; fix
`deriveLoopRootDisplayState` so a loop with no live runner is never `working`; add
`plainStatus(report)` next to `diagnoseLoop`, returning the section 7 words (seeded from polish
`STATE_PLAIN`). Tests in `test/loop-diagnose.test.js`, `test/loop-container.test.js`.

**PR 2: aflt starts its own runners.** Move `spawnLoopResume` behind `ensureLoopRunner(name, {
home })` (no-op on a live lock). `aflt loop start` registers and then launches the detached
runner, printing one line. `loop approve`, `loop retry`, `loop budget --resume`, and new
`loop resume --detach` use the same helper. Injected spawn in tests; no real processes.

**PR 3: Quiet, structured warnings.** Warning objects with codes and `quiet` on `validateFile`,
`startFromFile`, `initLoop`; honor explicit `"unlimited"`; drop the duplicate maxPhases
warning; recipes write `"unlimited"`. Fix `phaseCount` to accept `m0-init` style ids.

**PR 4: Engine models.** Land `lib/engine-models.js` and its tests (split out of polish
`test/wizard-defaults-first.test.js`); remove invalid Cursor ids from `wizard/models.js` and both recipes; add
`updateLoopModel`, `aflt loop model <name> <id>`, and `model` in `AFLT_MANAGED_LOOP_JSON_FIELDS`.
`checkModel` runs before any model is saved. A run-time fallback to `auto` becomes a coded
warning ("m0 used Auto; claude-opus-5.5 isn't available"), never a silent swap.
Optional: `aflt models [--engine E] [--json]` for scripts.

**PR 5: Start flow (ships first to users).** `aflt wizard [recipe]` on a TTY runs the clack flow;
non-TTY behavior (`--list`, `--dry-run --print`, `--set`) is unchanged. A headless recipe
executor reuses `controller`/`machine`/`state`/`runner`/`config-edit`/`checks` and runs steps
without per-step keys. `edit-file` only seeds (editing is a summary option); `commits: true` is
covered by the summary's "Makes local commits" line; `review-gate` runs its `checks`
automatically (failures use the 4.4 prompt); `ensure-dashboard` is skipped; a `choice` that
starts the loop becomes `aflt loop start` (PR 2); dry-run previews leave the default path. Each
step gets a plain `progress` label; a variable may set `"ask": true` (only `model` by default).
Rerunning a half-finished setup continues from the failed step and never repeats a step whose
result already exists (folder, commit, loop.json, loop state). Saved progress in
`wizard-state/` keeps step results only. Answers always come from the current summary, and a
changed answer that affects a finished step says so instead of reusing the old value.

Adds `@clack/prompts` to `optionalDependencies`. Until PR 7, the handoff opens today's
`aflt --interactive` on the Loops view (add `--view loops`); the old Wizard tab is removed and
`n`/`w` there runs the new flow. Includes `scripts/aflti-keypress-count.js` and a test that fails
above 5 keys.

**PR 6: Recipes.** Move both built-in recipes to the new fields; drop `ensure-scheduler` and the
run choice; update `docs/wizard-recipes.md`, `docs/tutorial/14-new-project.md`. Old recipes still
load (the executor maps old kinds).

**PR 7: Live view (Ink).** New `lib/interactive/live/`: list, detail, footer, overlays (model,
log, help, confirm), section 4 keys, `f` fix binding, alerts folded in. Reuses the collector worker
and `actions.js`. Deletes the neo-blessed view layer; swaps `neo-blessed` for `ink` + `react` in
`optionalDependencies`. Snapshot, key, contrast, and jargon tests.

**PR 8: Dashboard is only a viewer.** Dashboard stops hosting the loop scheduler: off by default
with a deprecation notice for one release, then delete `lib/loop-scheduler.js`,
`lib/scheduler-lease.js`, `lib/dashboard-ensure.js`, and the `ensure-dashboard` step kind. Loop
action POSTs shell out to `aflt loop approve|pause|resume|stop|retry|budget|model … --json`.
Remove scheduler state from the space picker. Extract `collectState` into `lib/fleet-snapshot.js`
and `focusHerdrSession` into the Herdr module so aflti no longer requires `lib/dashboard.js`.
Known gap: today the scheduler restarts a crashed runner on its own; after this PR the live view
says "not running" and `f` restarts it. Unattended auto-restart, if wanted later, belongs in an
`aflt service` job, not the dashboard.

**Ships first:** PRs 1-6. **Later:** PR 7 (live view), PR 8 (dashboard decoupling).

### 9a. The paused polish worktree

`~/github/wwlib/aflt-tui-polish` is uncommitted neo-blessed wizard work (1391 tests pass; a
measured 4-key start versus about 38). It is not merged as a branch; each PR copies its KEEP
pieces onto `main` with their tests. Rule: keep pure helpers that do not depend on the step list;
replace the step-list wizard flow itself, even though it cut the key count. It still shows steps,
still needs the dashboard to run a loop, and carries the section 2 model and re-run bugs.

| Polish piece | Verdict | Why / where it goes |
|---|---|---|
| `lib/engine-models.js` (`listModels`, `checkModel`, Cursor parser, 24 h cache, Copilot probe, `normalizeLoose`) | KEEP | PR 4, as is. Move `friendlyNameFor` into it, since `wizard/models.js` loses its lists |
| maxPhases change in `lib/loop.js` / `lib/loop-init.js` (no warning when unlimited) | KEEP | PR 3, then convert to warning codes |
| `wizard/plain.js` labels, explanations, `JARGON_DENY` | KEEP | PR 5 summary wording; `JARGON_DENY` seeds the section 7 jargon test |
| `wizard/status-panel.js` `STATE_PLAIN`, `plainLoopState`, `formatElapsed`, `formatBudgetUsed`, `phaseLabel` | KEEP, moved | PR 1, into `plainStatus` beside `diagnoseLoop`, so the CLI, aflti, and dashboard share one source |
| `status-panel.js` `createStatusPoller` | REPLACE | the live view reads the collector worker |
| `lib/interactive/styles.js` `isLowContrastPair`, `lowContrastViolations` | KEEP | PR 7 contrast test; the blessed style constants go |
| `scripts/wizard-keypress-count.js` and its baseline mode | KEEP the method | PR 5 `scripts/aflti-keypress-count.js` drives the new pure flow |
| `lib/interactive/hints.js` | KEEP the rule, REPLACE the code | "only list keys the handler accepts" becomes a live-view test; the key set changes |
| `wizard/summary.js` (defaults-first rows) | REPLACE | keep its idea (main rows vs. "Change a setting"); drop ✓/✗ marks, "(follows Model)", "watch it in the dashboard" |
| `wizard/model-picker.js` | REPLACE | clack's filtered select plus `checkModel`. The "Other" free-text row goes; port its loose-match tests |
| `wizard/progress-feed.js` (`translateLine` over CLI text) | REPLACE | steps report plain labels and coded warnings (rule 7.3); only the dedupe idea stays |
| `wizard/var-status.js`, neo-blessed edits to `ui.js`, `tui.js`, `tui-model.js`, `panes.js`, `view.js` | REPLACE | the step-list wizard is removed in PR 5 / PR 7 |
| `loopModel`, `loopModelExplicit`, `syncLoopModelFromMain` | DROP | one model value (section 6) |
| "Already started — press R then y" guard | DROP | `aflt loop start` is idempotent (PR 2, rule 7.6) |
| `runInBackground` row; recipe edits that keep `ensure-dashboard` | DROP | loops always run in the background via `ensureLoopRunner` |
| Recipe rewording (plain titles, `"ask": true` on `model`, `advanced` flags) | KEEP | PR 6 starting point |
