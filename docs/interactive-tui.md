# `aflt --interactive` live view

One screen that answers three questions: what is running, does anything need me, and what should I do about it. It is built with [Ink](https://www.npmjs.com/package/ink) and React (both optional dependencies, loaded only when you open the live view).

## Install

From the aflt package directory:

```bash
npm i ink react
```

Without them, `aflt --interactive` prints that install hint and exits `1`.

## Launch

Requires a TTY (without one it exits `1` with a message and never hangs). The live view shows every project (named space under `~/.agentfleet/spaces/`) at once, so it takes no project:

```bash
aflt --interactive
aflt --interactive --select my-loop                 # select that loop
aflt --interactive --select myproject/my-loop       # the same, when two projects have a loop of that name
aflt --interactive --view loops                     # select the first loop
aflt --interactive --view alerts                    # select the first row that needs you
aflt --interactive --view wizard                    # open the start flow immediately (same as pressing n)
```

A global `--space` is ignored here (never an error); press `P` to show one project. `-i` is **not** the live view flag (it remains the resume/import picker).

Each loop and session row belongs to its project: its status, whether its runner is alive, its details, log, making-of page and dashboard link (`?space=<project>`), and every key that acts on it use that project, whatever folder or project you started the live view from. Reading many projects stays cheap: a project with no loops and no sessions is skipped after a quick check, and a project whose files have not changed and that has nothing running reuses its last reading for up to 30 seconds.

## Layout

```
 aflt · all projects                                                 3 needs you · updated 14:12:31
 ▶ = has steps, Enter to unfold · ? = all keys and status words
┌─────────────────────────────────────────────────────┐┌───────────────────────────────────────────┐
│ ▾ quick-cli      !  ~/aflt-projects/quick-cli …     ││ quick-cli                                 │
│     ▾ quick-cli       loop · running                ││ Home: quick-cli                           │
│         m0-init        finished                     ││ Folder: ~/aflt-projects/quick-cli         │
│       ● m1-count       running                      ││ Running · step 2 of 4 · m1-count          │
│         eval           not started                  ││ Started 14:00 · 12m 0s so far             │
│         plan-next      not started                  ││ AI: Cursor · claude-opus-5-5-high         │
│     ▾ quick-cli-2   ! loop · waiting for you (…     ││ Limits: none · 41k tokens · 6 runs        │
│         m1-count       finished                     ││ Cost so far: 41k tokens                   │
│         m2-json        waiting for you              ││ Now: m1-count, working (try 1)            │
│     ▾ stale-loop    ! loop · not running            ││ Last: m0-init passed                      │
│     ▸ old-loop        loop · finished               ││ Notes (1)                                 │
│     ! fix-tests      chat · waiting for you         ││   · m0-init used Auto; claude-opus-5.5    │
│       doc-bot        chat · idle                    ││ isn't available  (x2)                     │
│ ▸ retro             empty                           ││                                           │
└─────────────────────────────────────────────────────┘└───────────────────────────────────────────┘

 ↑↓ move  enter fold  p pause  x stop  m model  n new  P projects  d dashboard  ? help  q quit
```

(The footer above is the 100-column frame from `test/fixtures/aflti-live-frame.txt`; a wider terminal also shows `L limits`, `l log`, `M making-of`, `D delete`, `v` (legacy soft-archived rows) and the space keys `R` and `S`.)

- **List (left).** Grouped by **space** (named fleet home): one header row per space (`▾` expanded, `▸` collapsed) shows the space name, a project folder when known, and a short rollup (*2 need you · 1 running · 2 chats*). Spaces that need you sort first and start expanded; quiet or all-finished spaces start collapsed. Under each space: its loops (each foldable with `enter` into steps; finished loops start folded), then other chats labelled *chat ·* status. Loop rows show *loop ·* plus status (*running*, *waiting for you (approval)*, *waiting on loop-a/publish2* for `waitFor`, *not running*, *finished*, …). Only step rows and chats get the `●` running dot when the agent is working. A legend line under the header explains fold marks and points to `?`. The list pane grows with status text up to about half the screen; a very narrow terminal cuts rows with `…`.
- **Details (right).** Every row shows **Home** (space) and **Folder** at the top when known; **Project** appears only when it differs from the space name (for example a shared `general` space). For a loop: status, start time and time so far (once the loop is finished, failed or stopped it reads `Started 09:08 · ran 1h 20m` and `Cost: …` instead of `… so far` and `Cost so far: …`), the AI and model, limits and what the loop's own steps used (when `aflt loop init` wrote the plan, the line reads `steps used …`, a `Plan writing: 149k tokens · 2 runs (aflt loop init; not counted in limits)` line follows, and the cost line gives the sum, `509k tokens · 6 runs in all, with plan writing`, which is what `aflt usage` counts), cost so far, then anything that needs you in plain words with the keys that fix it, the current step (while an AI step runs, the line under *Now:* says how long ago the engine last printed and how many calls it made so far: `last output 2 min ago · 14 calls so far`, `no output yet · started 3 min ago`, or after 10 quiet minutes `no output for 12 min` in yellow; a quiet step is still running and is not called stopped), the last passed step (with its eval score when that step's checks printed one: `Last: m0-init passed (eval score 20)`), notes (repeats folded as `(x2)`) and recent history. For a step or session: the prompt, the last reply, usage, and the log tail. Long text (a failure reason, a note, what a step must achieve) wraps to the pane's width and is shown in full; if the pane is too short for all of it, the last line reads `…` (open the log with `l`). A message under the list (what a key just did) wraps to the terminal width, at most three lines, ending with `…` only when it still does not fit.
- **Footer.** Only the keys that work on the selected row. Keys that are not shown do nothing. Each hint has a priority: when the terminal is narrow, the lowest go first (making-of `M`, delete `D` and `v` first, then limits `L`, jump `!`, log `l`, then `R`, `S`, `P` and `d`, the row's own actions, `n`), and `?` and `q` always stay. Every key still appears in `?` help. `P projects` shows when there is more than one project, `d dashboard` always (it starts the dashboard when none is serving), `R restore` always, `S spaces` when there is a space.
- **Header.** *all projects* or the one project shown, how many rows need you, and when the status was last read. If status cannot be read the header says *Can't read status right now (l for details)*.

Alerts are not a separate tab: a row that needs you (waiting for you, failed, not running, or a session that just started waiting) gets a `!` badge and counts towards *N needs you*. `!` jumps to the next one. Selecting a row acknowledges it.

## Keys

| Key | Where | What it does |
|-----|-------|--------------|
| `↑` `↓` / `j` `k` | anywhere | Move |
| `enter` | space or loop | Fold / unfold the space's contents, or a loop's steps |
| `S` | space header row | Zip this space and delete it (asks first; you type its name). The global `S` picker is hidden while a space header is selected |
| `!` | anywhere | Jump to the next row that needs you |
| `a` | loop or step waiting for approval | Approve and continue |
| `f` | loop with a problem | Do the suggested fix: start it now, start it again, try the failed step again, raise or remove the limit that stopped it |
| `p` | running loop | Pause after the current step |
| `r` | paused or stopped loop | Start it again |
| `x` | loop or busy session | Stop (asks first) |
| `c` | finished loop | Continue with new steps from its loop file (asks first) |
| `m` | loop | Change the model (applies from the next step) |
| `L` | loop | Change a limit (tokens, runs, hours, steps) |
| `M` | loop | Open the making-of page |
| `t` | failed step | Try that step again (asks first) |
| `l` | loop, step, session | Log (follows new lines; `F` stops following) |
| `o` | session with a Herdr pane | Open it in Herdr |
| `r` | session | Resume in Herdr (asks first) |
| `s` | session | Send a message |
| `d` | anywhere | Open the dashboard for this project (`?space=`), starting it in the background when it is not running; if it cannot start, the status line shows `aflt dashboard` |
| `n` | anywhere | Start a loop from a recipe or a one-off task |
| `P` | anywhere | Show one project or all of them (when you have more than one) |
| `D` | loop, step, session | Delete for good (type the name to confirm) |
| `S` | anywhere (when there is a space, except on a space header) | Zip a whole space and delete it (asks first; you type its name) |
| `R` | anywhere (also with no spaces) | Restore a zipped space: pick a zip or type a path, read what it will do, then confirm |
| `v` | anywhere | Show or hide rows still flagged **legacy soft-archived** in the registry (`aflt archive`, deprecated) |
| `?` | anywhere | Key reference and settings (scrolls with `↑↓`, `PgUp`, `PgDn`) |
| `q` / `Ctrl-C` | anywhere | Quit |

Every loop action calls the loop library and then makes sure something is running the loop (the same background runner `aflt loop start` uses). Nothing needs a dashboard. The dashboard does not restart a loop whose runner crashed, and nothing else does either: the loop shows as not running, and `f` starts its runner again.

### Delete a project

On a loop (or one of its steps) the project is the loop's sessions: the loop itself, every step and worker under it, and the `loop-init-<name>` session that wrote the loop file. On a chat under a space header (not under a loop) it is that session and the sessions under it.

- **Delete** (`D`) asks you to type the name, then does what `aflt purge --with-children` does: it deletes aflt's record of the sessions, their run logs, results and plans, and their Cursor/Copilot agent chats. For a loop it also deletes the loop's saved state (`loops/<name>/` in that project's space), so `aflt loop status` no longer lists it. Your project folder is kept. Delete can't be undone. To keep a restorable copy instead of deleting in place, use `aflt space archive` (`--project NAME` moves one project to a zip) or zip the whole space with `S` / `aflt space archive <space>`.
- Refuses while the loop is running or waiting: stop it with `x` first.

Per-session **soft archive** (`aflt archive` / `aflt unarchive`, and the old live-view `A` / `u` keys) is deprecated. `v` only reveals rows that still have the legacy `archived` flag so you can delete them or migrate with `aflt space rehome --archived --to …` before `aflt space archive`.

### Zip and delete a space (`S`)

A space is a whole fleet home (every project in it), not one project. `S` lists every space with its loop and session counts; `enter` on one starts:

0. **Tools.** The moment you press `S`, aflt checks that the `zip` and `unzip` programs are installed. If one is missing, a notice names it and shows how to install it (`sudo apt install zip unzip`, `sudo dnf install zip unzip`, `brew install zip unzip`), and the space picker does not open. `aflt doctor` shows the same check as `archive_tools`.
1. **Check.** Nothing is written. If anything is in the way, a notice says what and what to do, and stops.
2. **Zip.** The whole space (sessions, run logs, loops, memory folder, and the Cursor/Copilot chats) goes to one zip in `~/aflt-archives`. The path and size are shown.
3. **Check again** against that zip. A problem that appeared meanwhile is shown the same way; the zip is kept.
4. **Ask.** Type the space's name to delete it. The question takes the whole screen: a short first line, then *Will remove:* (the space's sessions, run logs, loops, memory folder and Cursor/Copilot chats, plus what else goes with the space, such as the wizard's saved progress for its project folder and the Doc Bot entries waiting for its sessions) and *Will keep:* (your project folder and its `.agentfleet.json`, Cursor's own project folder, and the zip), one item per line. `esc` or a wrong name deletes nothing and says where the zip is.

Your project folders are kept, with their `.agentfleet.json` (it still names the deleted space; the next aflt command run there says so), and so is Cursor's own `~/.cursor/projects/<slug>` folder. A Cursor folder made for a folder inside the space (such as `…-spaces-<space>-results`) is removed when it holds only Cursor's `.workspace-trusted` trust marker (and at most this space's own transcripts) and listed as kept when it holds anything else. After the delete, the line under the list says the space is deleted and where its zip is, and a notice lists everything else that was removed or kept, one item per line, wrapped to the screen; `esc` closes it. The zip is kept too (the only copy of what was deleted; `aflt space restore <zip>` brings the space back, see [how to retire a space](how-to/retire-a-space.md#restore-a-space-from-its-archive)). The live view never stops anything: a running session or loop, a per-space dashboard or LaunchAgent, or an `AGENTFLEET_HOME` exported in your shell (pointing at this space or elsewhere) blocks the delete, and you end it yourself (select a loop or session and press `x`). Any space can be deleted; the checks decide. Same checks as `aflt space archive` and `aflt space retire` ([how to retire a space](how-to/retire-a-space.md)).

### Restore a zipped space (`R`)

`R` brings a space back from a zip, the way back from `S` (and from `aflt space archive`). It works with no spaces left, which is when you need it most.

0. **Tools.** Like `S`, it first checks that `zip` and `unzip` are installed. If one is missing a notice says so, with install hints, and nothing opens.
1. **Pick a zip.** The zips in `~/aflt-archives`, newest first, each with its size; the last row lets you type a path instead (`~/` works). Nothing is written yet.
2. **Read.** A summary says what will happen: the space's name, the zip and the aflt version that made it, where the space will be, how many files, sessions and loops, how many chats are put back and left alone for each engine in the zip (only those engines are named, and a Cursor chat and its transcript count as one chat: `Cursor chats: 5 will be put back (with their transcripts), 0 left alone.`; chats already on this computer are never replaced), and any warning (for example a setting that was left out of the zip for safety and must be set again). If something is in the way (not a zip, a loop still running, and so on), a notice says what and nothing is written.
3. **Confirm.** `enter` restores it; `esc` cancels. The restore repeats the same checks first. The result is shown as a notice; open the space with `P`.

If a space with that name already exists, you choose: **restore it under a new name** (first, so `enter` is the safe choice; you type the name, and a name that is taken or not allowed asks again), **replace the existing one** (its folder is moved to `~/.agentfleet/restore-backups`, not deleted, and the summary says so before you confirm), or **cancel**. Nothing existing is ever merged into or silently overwritten. On the command line the same thing is `aflt space restore <zip> [--as NAME] [--overwrite] [--dry-run]`, see [how to retire a space](how-to/retire-a-space.md#restore-a-space-from-its-archive).

### Overlays

- **Model.** Type to filter (`opus max` finds `claude-opus-5-5-max`), `↑↓` to move, `enter` to use it. The list comes from the loop's engine, and the line above it says which list it is: *live list from Cursor*, *saved Cursor list (refreshed daily)*, or, when the engine could not be asked, *built-in list (couldn't ask Cursor for its models)* (aflt's own short fallback; Copilot has no list command, so its list reads *known Copilot models*). The start flow's model question uses the same wording. A typed id that is not listed is checked with the engine first; a rejected id keeps the picker open with the engine's message and a *did you mean* suggestion.
- **Log.** `↑↓` / page keys scroll, `g` / `G` top and bottom, `F` follow on or off, `esc` closes.
- **Confirm.** `y` or `enter` does it, `n` or `esc` cancels.
- **Help (`?`).** A key reference grouped by area (move and select, loop actions, sessions, archive and delete, spaces, views and opening things, general, and the keys inside logs, pickers and questions), with a one-line legend of the status words first. It is built from the same key table as the footer and the key handler (`keymap.js` `helpSections`), so it lists every key that works and cannot drift; `test/interactive-live-polish.test.js` fails when a bound key is missing. It scrolls with `↑↓`, `PgUp`, `PgDn`. Two settings live here too: `b` bell when more rows need you, `h` highlight rows that need you; each shows on or off.

## Starting something new (`n`, `aflt wizard`)

`n` closes the live view and runs the start flow in the same terminal (the process keeps hold of the terminal while the prompts run, so it cannot exit between the two screens), which asks *A loop from a recipe* or *A one-off task*. A one-off task starts a headless run with your prompt in the project shown (`P`), else the project of the current folder. The live view always comes back: with the new loop selected after a start, unchanged after you cancel or if the flow fails (if `P` was hiding its project, all projects are shown again). Keys work again as soon as it is back, also after a start flow that showed a progress spinner (fixed in #74: the spinner's prompt pauses stdin, so the handoff resumes it before the live view mounts).

`aflt wizard [recipe]` on a terminal runs the same flow, built with [@clack/prompts](https://www.npmjs.com/package/@clack/prompts) (optional dependency; without it the command prints an install hint):

```bash
npm i @clack/prompts
aflt wizard                      # pick a recipe
aflt wizard quick-example        # skip the recipe question
aflt wizard quick-example --set model=gpt-5   # skip the model question
aflt wizard quick-example --set engine=copilot --set project=my-app
```

1. **Which recipe?** — skipped when you name one. Built-ins: `quick-example`, `retro-rpg-example`, `holdout-improve-example` (a two-loop sealed holdout demo, see [holdout evaluation](how-to/holdout-evaluation.md)); your own in `~/.agentfleet/recipes/` (see [wizard-recipes.md](wizard-recipes.md)).
2. **Which agent should do the work?** — Cursor or Copilot (Cursor is the default). An engine that is not installed here is still listed, marked *not installed here*.
3. **Which model?** — the list comes from the engine you chose (`cursor-agent models`, or Copilot's known ids); Cursor's default is `auto`. Type to filter (`opus 5.5` finds `claude-opus-5-5-high`); *All N models…* shows the full list; a typed id that is not listed can be used as is and is checked with the engine first. A rejected id is shown with the engine's message and a *did you mean* suggestion; it is never accepted or swapped silently. Changing the engine starts the model back at Auto, since an id from one engine is not valid in another.
4. **Project folder** — a text question prefilled with `~/aflt-projects/<name>` (the recipe's projects folder, the same wherever you started aflt; `--set projectsDir=…` changes it), where the name is the recipe's default (for example `quick-cli`) or the first free one: `quick-cli`, `quick-cli-2`, `quick-cli-3`… A name is free when there is no folder of that name, no named space of that name, and no loop of that name in it. A setup of the same recipe that stopped part way keeps its name so it is picked up. The last part of the path is the project name. It is normalized to lowercase letters, digits and dashes (`Retro RPG v1.2` → `retro-rpg-v1-2`; you are told when it changes), and the folder, the space and the loop all use that one name. The folder must be inside a folder that already exists, except the recipe's projects folder itself (`~/aflt-projects` is created when the setup starts); a problem is shown as you press Enter.
5. **Summary** — every other setting as a plain line (folder, AI, approvals, tools, limits, git, brief) with **Start** / **Change a setting…** / **Cancel**. Changing a setting returns to the summary. Before the summary offers Start, three checks can replace it with a question: the project name is already used (*Watch it* / *Start a new one as …* / *Change a setting…* / *Cancel*), the chosen engine is not installed here, and, for a recipe that makes commits (both built-ins), git's `user.name` or `user.email` is missing. The last shows the `git config --global …` command for each missing value with *I set it, check again* / *Change a setting…* / *Cancel*; nothing is created or committed until it passes, and aflt never sets an identity for you (`aflt doctor` has the same check as `git_identity`).
6. **Progress** — one line per step while the steps run in the background (no per-step keys). The plan check runs by itself; when it finds a problem you get *Write the plan again* / *Start anyway* / *Open the plan in your editor* / *Show the full log* / *Stop here*. Problems that could push code or let the AI change its own tests cannot be skipped.
7. **Live view** — `aflt --interactive --view loops --select <project>/<loop>` opens with the new loop selected. When the loop has started, the wizard also makes sure the shared dashboard is serving and prints `Dashboard: <url>` (`http://127.0.0.1:8787/?space=<project>` or the port it chose), or `Dashboard: not running. Start it with: aflt dashboard`; it never fails because of the dashboard.

Every question is a visible prompt; `Esc` goes back one question (from the first one it cancels). A value given with `--set` (`engine`, `model`, `project`, `projectsDir`) is not asked. Recipes may add questions with `"ask": true` on a variable. Recipe, engine, a model change, the suggested folder and Start are one key each: `scripts/aflti-keypress-count.js` counts 6 keys for `quick-example` (5 with the recipe named); the test fails above 7.

**Rerunning.** Progress is saved per recipe and project folder under `~/.agentfleet/wizard-state/` and keeps step results only, never answers. Run `aflt wizard` again with the same recipe and folder and it picks up from the step that failed; finished steps are never repeated (the project folder, commits, the loop file and the loop itself). Answers always come from the current summary; if a changed answer affects a finished step, the summary says it runs again with the new settings. When the folder already holds a finished project the flow offers *Watch it*, *Start a new one as <name>-2*, or *Change a setting…*.

The start flow never pushes unless a recipe step sets `allowPush: true` (the summary's git line says so). Local commits are covered by the summary's *Makes local commits; never pushes* line. `aflt` steps run `node <package>/bin/af.js …` (same CLI as your install) in the project's own space.

Non-TTY (unchanged): `aflt wizard --list [--json]`, `aflt wizard quick-example --dry-run --print [--json]`, `--set name=value`.

## Colors

The terminal's own foreground and background everywhere; no background colors. The selected row is inverse video. Color appears only on status words and dots (green running or finished, yellow waiting, red failed or stopped, dim not started). `NO_COLOR` turns color off (bold, dim and inverse stay).

## Under the hood

Status is read every few seconds in a worker thread (`lib/interactive/collector-worker.js` → `live/spaces-snapshot.js`, one `fleet-snapshot.collectStateForHome` per project; the live view never loads `lib/dashboard.js`), so keys stay responsive and the UI thread never reads state files; Herdr is probed at most every 10 seconds. Code: `lib/interactive/live/` (`rows.js` list, `keymap.js` the one table behind both the footer and the key handler, `detail.js`, `store.js`, `app.js` Ink components, `loop-actions.js`, `services.js`).

Print a frame from built-in example data, without a terminal or any real loops:

```bash
node scripts/aflti-live-snapshot.js
node scripts/aflti-live-snapshot.js --select loop:quick-cli/quick-cli-2 --keys "?" --columns 100 --rows 24
```

Tests: `test/interactive-live.test.js` (frame snapshot in `test/fixtures/aflti-live-frame.txt`; refresh with `UPDATE_SNAPSHOTS=1`), `test/interactive-spaces.test.js` (two projects), `test/interactive.test.js`.
