# Kick off a loop from the live view (Tile Quest RPG)

A hands-on walkthrough: install aflt, start the **Tile Quest RPG** recipe from `aflt --interactive`, watch the loop in the live view and the dashboard, review it with `aflt making-of`, and play the game. Screenshots are from a real Copilot Auto run on 6 December 2026 (America/New_York) that created `~/aflt-projects/retro-rpg-tui`.

The text describes aflt 0.1.1 (the version was reset to 0.1.0 for the first npm publish; it follows 1.15.16). The screenshots predate some later changes (the live view is now grouped by space, with other wording and keys; the engine and project folder questions; the dashboard's Usage button); where a screenshot and the text differ, the text is current.

Aligned with [tutorial/01-install.md](tutorial/01-install.md), [SETUP.md](SETUP.md), [interactive-tui.md](interactive-tui.md) (canonical live-view and start-flow reference), and [tutorial/09-loops.md](tutorial/09-loops.md).

The same loop commands still work from the CLI without the live view — see [hello-aflt from the CLI](#hello-aflt-from-the-cli) below. Self-improve loop (worktree + verify tiers): [self-improve-runbook.md](self-improve-runbook.md).

## 1. Install aflt

```bash
npm install -g @wwlib/aflt
# or: npm install -g github:wwlib/aflt

# Contributors:
# git clone https://github.com/wwlib/aflt.git ~/github/wwlib/aflt && cd … && npm link
# or: npm install -g .
# or: chmod +x bin/af.js   # git stores it non-executable; symlinks need the exec bit
#     for n in agentfleet af aflt; do ln -sfn "$(pwd)/bin/af.js" ~/.local/bin/$n; done
```

Ensure the npm global bin dir and `~/.local/bin` are on `PATH` (`which aflt`). The live view needs the optional `ink` and `react` packages; the start flow needs `@clack/prompts`. They are optionalDependencies of the aflt package (a missing one prints an install hint and exits).

```bash
aflt --version
aflt setup --apply
aflt engine              # default engine + source
aflt doctor --strict     # preflight before a long loop run
```

## 2. Install and sign in to an engine

Add `~/.local/bin` to PATH if Cursor installed `cursor-agent` there:

```bash
export PATH="$HOME/.local/bin:$PATH"
```

### Copilot (used in these screenshots)

```bash
npm install -g @github/copilot
copilot
# complete browser / device sign-in
```

The Tile Quest RPG recipe defaults to Copilot on Auto.

### Cursor

```bash
curl https://cursor.com/install -fsS | bash
cursor-agent status
```

The start flow lists an engine even when it is not installed here (marked *not installed here*). Pick one that is installed, or the loop cannot run.

### Preflight

```bash
aflt doctor --strict
```

## 3. Open the wizard

```bash
aflt --interactive --view wizard
```

This opens the start flow immediately (loop from a recipe, or a one-off task) — that is what these screenshots used. Plain `aflt --interactive` opens the main live view instead; press **`n`** there to start the same flow. After you start or cancel, the live view comes back. `aflt wizard` is the same flow but starts at *Which recipe?* (it does not ask loop vs one-off). A global `--space` is ignored by the live view; each wizard project gets its own space, named after the project. The `AFLT_SPACE` environment variable is no longer used.

## 4. Choose a loop from a recipe

![Start flow: What do you want to start? A loop from a recipe is selected](images/quickstart-loops/01-wizard-start-type.png)

`↑` `↓` to move, **Enter** to confirm. Choose **A loop from a recipe**.

## 5. Pick the Tile Quest RPG example

![Which recipe? Tile Quest RPG example is selected](images/quickstart-loops/02-wizard-recipe.png)

Select **Tile Quest RPG example** (hint: *longer; story, art, 8 milestones*). The recipe id is `retro-rpg-example`. **Quick CLI example** (`quick-example`) is the shorter built-in loop.

After the recipe, the wizard asks **Which agent should do the work?** (Cursor or Copilot; this recipe defaults to Copilot). That question is not in this screenshot set. Next it asks which model, then the project folder (see section 7).

## 6. Pick a model

The model list comes from the engine you chose. These shots show *Copilot · known Copilot models* with **Auto (default)** selected. Type to filter, or press **Enter** to keep Auto. Changing the engine later resets the model to Auto, because an id from one engine is not valid in another.

## 7. If the project already exists

If a project named `retro-rpg` already exists, the flow says so instead of opening a blank folder question:

![retro-rpg already exists (its loop is finished): Watch it, Start a new one as retro-rpg-2, or Change a setting](images/quickstart-loops/03-wizard-project-exists.png)

You can **Watch it**, **Start a new one as retro-rpg-2**, **Change a setting…**, or **Cancel**. In this run, **Change a setting…** was used, then **Folder**:

![Which setting? Folder (~/aflt-projects/retro-rpg already exists)](images/quickstart-loops/04-wizard-change-folder.png)

The folder was set to `~/aflt-projects/retro-rpg-tui`. The last part of the path is the project name; the folder, the space and the loop all use that one name (normalized to lowercase letters, digits and dashes).

On a first run, with no existing `retro-rpg`, the wizard asks for the project folder up front, prefilled with the first free name (`retro-rpg`, then `retro-rpg-2`, …). A name is free when there is no folder, named space, or loop of that name.

## 8. Confirm the summary and start

![Ready to start retro-rpg-tui: Copilot Auto, never stops to ask you, Start selected](images/quickstart-loops/05-wizard-summary.png)

The summary lists every other setting: folder (new), AI, approvals, tools, limits, git, and brief. This recipe's defaults are **Never stops to ask you**, agents run commands without asking each time, no limits, and *Makes local commits; never pushes*. **Start** begins the steps. **Change a setting…** returns to the summary after an edit. **Esc** goes back one question (from the first question it cancels).

Because this recipe makes commits, the wizard also checks your git identity as soon as the summary is ready. If `user.name` or `user.email` is missing it shows the exact `git config --global user.name "Your Name"` / `git config --global user.email "you@example.com"` command for each missing value instead of the summary, with *I set it, check again*, *Change a setting…* and *Cancel*. Nothing is created or committed until it passes, and aflt never sets an identity for you.

## 9. Watch the setup steps

![Wizard progress: brief, project folder, AI settings, starting docs, then Writing the plan from the brief](images/quickstart-loops/06-wizard-progress.png)

One line per step, including **Writing the plan from the brief…** (an AI call; usually 1–4 minutes). The plan check runs by itself. Then the loop is started in the background (*Keeps running in the background if you close this window*), the wizard starts the dashboard in the background if it is not already serving and shows its address (`Dashboard: http://127.0.0.1:8787/?space=retro-rpg-tui`), and the live view opens with the new loop selected and that line at the bottom. The wizard never pushes unless a recipe step sets `allowPush: true`.

## 10. Watch the loop in the live view

![Live view for project retro-rpg-tui: the loop is running, m0-init working, steps m1–plan-next not started](images/quickstart-loops/07-live-view-running.png)

The live view shows every space at once: the header reads *aflt · all projects* (with *N needs you* when something does), and the list is grouped by **space**. Each space has a header row (`▾` open, `▸` folded) with its name, the project folder when known, and a short summary such as *1 running*; under it come the space's loops, each with its steps, then its other sessions labelled *chat ·* and a status. Spaces that need you come first and start open; quiet or finished ones start folded, and `enter` folds or unfolds a space or a loop. (The screenshot is from an older build: it shows one project with no space header.) Here the `retro-rpg-tui` space holds the `retro-rpg-tui` loop with **m0-init** running (step 1 of 11: m0-init through m8-eval, live-eval, and plan-next; a step that has not started reads *not started*, including plan-next). The right pane shows **Home** (the space) and **Folder**, then status, AI (Copilot · Auto), and recent events. The footer lists only the keys that work on the selected row; on a running loop: `p` pause, `x` stop, `m` model, `L` limits, `l` log, `M` making-of, `D` delete, `n` new, `P` projects, `v` (show rows still marked archived by the deprecated `aflt archive`), `d` dashboard (opens it, starting it if needed), `?` help, `q` quit, plus `R` (restore a zipped space) and `S` (zip and delete a space). On a space header row, `S` zips and deletes that space. There is no archive key any more: to keep a copy, zip the space with `S`. A narrow terminal drops the least important ones first; `?` always lists every key.

The loop keeps running in the background if you quit the live view. `?` is the full key reference. Details: [interactive-tui.md](interactive-tui.md).

## 11. Open the dashboard

The dashboard is a viewer: it never starts or restarts loops on its own. Loops run in the background after the wizard (or `aflt loop start`). **Start**, **Resume**, **Approve**, and **Retry** on the Loops tab start that loop's runner only if nothing is already running it.

The wizard already started the dashboard and showed its address. Open that address, or press **`d`** in the live view: it opens the dashboard for the selected project, starting it if needed. If the dashboard could not start, the wizard and `d` say so and show the command to run by hand:

```bash
aflt dashboard
```

One dashboard shows every space. Pick `retro-rpg-tui` in the **Space** dropdown, or open `http://127.0.0.1:8787/?space=retro-rpg-tui` (use the port the command prints if 8787 is taken). The header toggle has four views: History, Graph, Loops and **Usage** (the data of `aflt usage` across every space; the screenshots below were taken before it was added).

![Dashboard Graph view for space retro-rpg-tui: the project, loop master, loop-init session, and running m0-init](images/quickstart-loops/08-dashboard-graph-early.png)

Graph view early in the run: the project, its loop master, the `loop-init` session, and the working `m0-init` phase.

![Dashboard Loops view: retro-rpg-tui running m0-init Scaffold, phase tree pending](images/quickstart-loops/09-dashboard-loops-running.png)

Loops tab, still on m0-init (*Scaffold*). The phase tree lists the rest as pending. Each loop has a **Making of** button.

![Dashboard Graph with the live view overlaid: m0-init completed, m1-art running](images/quickstart-loops/10-dashboard-graph-and-live-view.png)

A little later: m0-init is completed (blue), **m1-art** is working. The live view (updated 13:20) shows step 2 of 11, *Last: m0-init passed (score 1)* (current aflt labels it *eval score 1*), and cost so far (487k tokens · 1 run).

## 12. See exactly how it was built (making of)

<a id="7-see-exactly-how-it-was-built-making-of"></a>
<a id="see-exactly-how-it-was-built-making-of"></a>

Press **`M`** on the loop in the live view, or use the **Making of** button on the Loops tab (`/making-of/retro-rpg-tui?space=retro-rpg-tui`), or:

```bash
aflt --space retro-rpg-tui making-of retro-rpg-tui
# → ~/.agentfleet/spaces/retro-rpg-tui/loops/retro-rpg-tui/making-of.html

aflt --space retro-rpg-tui making-of retro-rpg-tui --out ~/Desktop/retro-rpg-tui-making-of.html \
  --build-url http://127.0.0.1:8812/          # link the playable build
aflt --space retro-rpg-tui making-of retro-rpg-tui --serve --port 8797   # live page + raw diffs
aflt --space retro-rpg-tui making-of retro-rpg-tui --out site/making-of.html --with-files
# → site/making-of.html + site/making-of-files/ (every commit diff and seed/eval/tracked file
#   as a small HTML page, all linked) for any static host
aflt --space retro-rpg-tui making-of retro-rpg-tui --json    # summary: calls, tokens, credits/$, commits
```

During a run the page is a snapshot of that moment (reload for newer calls). A running Cursor step's calls appear as the engine makes them (aflt appends its stream-json events as they arrive and rebuilds the call list every few seconds), and the running step says `working · last output 2 min ago`, or `no output for 12 min` after 10 quiet minutes (the step is still running; the engine idle timeout, 15 minutes by default, is what ends it). Tokens for a Cursor run arrive when that run ends, because Cursor reports them once.

![Making-of page mid-run: m0-init through m2-village passed, m3-npcs running, 76 AI calls in 7.8 minutes](images/quickstart-loops/11-making-of-mid-run.png)

Mid-run making-of (m3-npcs still running): 76 AI calls, 108 tool calls, 7.8 minutes of wall time, 5 local commits. This run had not yet recorded Copilot AI credits (0 of 76 calls).

![Dashboard Graph and live view after the loop finished: every phase node completed, live view shows finished in 37m 46s](images/quickstart-loops/12-dashboard-graph-finished.png)

When the loop finishes, Graph shows one completed node per phase. The live view (updated 14:05) says *finished* — 37m 46s, 22.9M tokens, 11 runs, *Last: plan-next passed* (current aflt words the finished loop's details as *Started … · ran 37m …* and *Cost: …* instead of *so far*). The footer then offers **`c`** to continue with new steps.

![Completed making-of for retro-rpg-tui: 389 AI calls, 600 tool calls, 37.5 minutes, 11 commits](images/quickstart-loops/13-making-of-complete.png)

The completed page: 389 AI calls, 600 tool calls, 37.5 minutes, 11 commits, 21.89M input tokens and 186.7k output tokens. Every build phase passed; **live-eval** is a script step (no AI call); **plan-next** took 11.3s. Credits were still not recorded on this run (0 of 389 calls), so no dollar figure is shown. Costs are never estimated: Copilot credits come from its usage records (1e9 nano-AIU = 1 credit = $0.01); Cursor reports tokens per run and no cost, so its page shows tokens only.

What aflt records for this (per phase session, `<space folder>/runs/<session>/`):

| File | Contents |
|------|----------|
| `engine/copilot-<chatId>.events.jsonl` | Copy of Copilot's own session log (messages, tool calls + results, per-call usage and AI credits) |
| `engine/cursor-<chatId>-<time>.stream.jsonl` | Every Cursor `--output-format stream-json` event (loop phases now run Cursor in stream-json) |
| `engine/cursor-<chatId>.transcript.jsonl` | Copy of Cursor's agent transcript |
| `calls.jsonl` | One normalized line per model call: `phase, index, timestamp, engine, model, input, output, toolCalls, tokens, cost, costBasis` |
| `session-context.json` | System prompt(s), runtime instructions, tool-definition size — once per session |
| `usage-summary.json` | Token rollup; a headless run is counted once (Copilot `credits` / `usd` + `costBasis` when reported) |

## 13. Inspect a session in Herdr

![Herdr desktop: loop-init-retro-rpg-tui Copilot tab that drafted loop.json and the prompt files](images/quickstart-loops/14-herdr-loop-init.png)

If Herdr is installed, press **`o`** on a session that has a Herdr pane, or open the session from the **aflt sessions** panel. This shot is the `loop-init-retro-rpg-tui` Copilot tab — the wizard step that wrote `.agentfleet/loop.json` and the phase prompts. See [tutorial/04-herdr.md](tutorial/04-herdr.md).

## 14. Play the game

From the project folder:

```bash
cd ~/aflt-projects/retro-rpg-tui
npm start
```

The Tile Quest RPG recipe's default dev-server port is **8812**. Open `http://127.0.0.1:8812/` (`/health` returns `ok`). `PORT` overrides the default.

![Tile Quest: the wanderer in Brackenford, quest Speak with the elder](images/quickstart-loops/15-tile-quest-town.png)

You start in the village (here, Brackenford). The side panel shows HP, gold, food, the quest, and a mini-map. The log says *Welcome to Brackenford. Press ? for help.*

![Tile Quest dungeon: Floor 1, after slaying a cellar rat, fighting creeping mold](images/quickstart-loops/16-tile-quest-dungeon.png)

The dungeon is a separate floor, with combat in the log (*You slay the cellar rat! +2 XP.*) and stairs back up (**K** to climb).

![Tile Quest help: command list, including talk, inventory, stairs, and dialog](images/quickstart-loops/17-tile-quest-help.png)

Press **`?`** for the command list (arrows / WASD, **T** talk, **G** get, **K** climb, **M** overview map, and the rest). Press any key to return.

![Tile Quest dialog: talking to Little Wren, who answers NAME](images/quickstart-loops/18-tile-quest-dialog.png)

**T** then a direction talks to an NPC. Type a keyword and press Enter (*NAME*, *JOB*, a topic, or **BYE** / Esc to leave).

---

## Hello-aflt from the CLI

The **hello-aflt** tile-dungeon loop is the shorter, docs-only example you can run entirely from the CLI (no live view required). Use a named space and pass `--space` on each command unless `aflt init` recorded `"space"` in the project's `.agentfleet.json`.

### Model selection

Precedence for loop workers: phase `model` → definition `model` → `COPILOT_MODEL` (Copilot only) → `config.json` `defaultModel`. Example:

```bash
export COPILOT_MODEL=claude-sonnet-5.5   # any model your Copilot plan offers; `auto` when the account default is unavailable
# or set "model" on the loop JSON / phase
```

Model ids come from the engine, not from aflt. See what an engine offers, and change the model of a loop that is already running:

```bash
aflt models --engine cursor            # ids from `cursor-agent models` (saved for 24 h; --refresh asks again)
aflt models --engine copilot           # Copilot has no list command: known ids, checked when you save one
aflt loop model hello-aflt claude-sonnet-5.5          # checked with the engine, then used from the next phase
aflt loop model hello-aflt gpt-5.2 --phase m3         # only phase m3
aflt loop model hello-aflt claude-opus-5-5-high --engine cursor   # switch engine too
aflt loop model hello-aflt                            # show the current model
```

Cursor and Copilot name the same model differently (`claude-opus-5-5-high` on Cursor, `claude-opus-5.5` on Copilot). An id the engine does not know is refused with a "Did you mean …?" suggestion; `--no-check` saves it anyway. `aflt loop init --model` and `aflt wizard --set model=` run the same check. If a phase still falls back to Auto at run time, `aflt loop status` shows a warning such as `m0 used Auto; claude-opus-5.5 isn't available`.

### Empty repo + isolated space

```bash
mkdir -p ~/tmp/td && cd ~/tmp/td
git init -b main
aflt space create td-copilot
export AGENTFLEET_ENGINE=copilot
```

Pass `--space td-copilot` on each `aflt` command for this space (or let `aflt init` record `"space"` in the project's `.agentfleet.json`, after which commands run from the project folder pick it up).

### Validate and run hello-aflt (from scratch)

Default **hello-aflt** is docs-only: no game code or HTML in the seed. The loop, prompts, and checks live under `.agentfleet/` inside your project folder. `plannedPhaseGate: "none"` is intentional (improve phases need no approval gate).

`AFLT_HOME` is where the aflt package lives: the npm package ships `examples/`, so after `npm install -g @wwlib/aflt` it is `"$(npm root -g)/@wwlib/aflt"`; with a checkout, use your clone path.

```bash
AFLT_HOME="$(npm root -g)/@wwlib/aflt"   # or your clone, e.g. ~/github/wwlib/aflt
mkdir -p ~/aflt-projects/td && cd ~/aflt-projects/td
"$AFLT_HOME/examples/loops/hello-aflt/install.sh"
# or: cp -R "$AFLT_HOME/examples/loops/hello-aflt/seed/." .
git init -b main && git add -A && git commit -m "Seed hello-aflt"
# --space is required for loop run unless the project .agentfleet.json records space (e.g. after aflt init)

aflt --space td-copilot loop validate .agentfleet/loop.json --json
aflt --space td-copilot loop run .agentfleet/loop.json --dry-run --json
aflt --space td-copilot loop run .agentfleet/loop.json
```

The first phase, `seed-docs`, is a script phase (no AI call) that checks the repo holds only the seed. M0 is a real agent build from `SPEC.md`, checked by `.agentfleet/checks/m0-check.cjs`.

The hello-aflt game serves from the game repo (`npm start`, default `http://127.0.0.1:8792/`; `?seed=42` gives a repeatable map). Review a run with `aflt --space td-copilot making-of hello-aflt` — see [making of](#see-exactly-how-it-was-built-making-of) above.

### Background (no dashboard needed)

Prefer this or **tmux** for unattended runs — not `nohup`.

```bash
aflt --space td-copilot loop start .agentfleet/loop.json --json   # starts a background runner; safe to repeat
aflt --interactive                                               # watch it (optional; shows every space)
```

The runner logs to `<space folder>/logs/loop-<name>.log`.

Then `aflt loop status hello-aflt --json`, `loop resume` / `loop approve` / `loop pause` / `loop stop` from the project dir (the project's `.agentfleet.json` selects the space). From any other folder pass `--space` (e.g. `aflt --space td-copilot loop stop hello-aflt`).

### Non-default: copy M0 in with a script (`hello-aflt-seeded`)

[`examples/loops/hello-aflt-seeded/`](../examples/loops/hello-aflt-seeded/README.md) — `aflt loop run "$AFLT_HOME/examples/loops/hello-aflt-seeded/hello-aflt.json"` from an empty `git init` repo (M0 = `seed-m0.js`, no AI call).

### Copilot one block

```bash
npm install -g @wwlib/aflt         # or: npm install -g github:wwlib/aflt
npm install -g @github/copilot && copilot
export PATH="$HOME/.local/bin:$PATH"
aflt doctor --strict
aflt --interactive --view wizard   # pick Tile Quest RPG example
# or, hello-aflt from the CLI:
# mkdir -p ~/tmp/td && cd ~/tmp/td && "$(npm root -g)/@wwlib/aflt/examples/loops/hello-aflt/install.sh"
# git init -b main && git add -A && git commit -m "Seed hello-aflt"
# export AGENTFLEET_ENGINE=copilot
# aflt space create td-copilot
# aflt --space td-copilot loop run .agentfleet/loop.json
# another terminal (then open http://127.0.0.1:8787/?space=td-copilot):
# aflt dashboard --port 8787
```

### Cursor one block

```bash
npm install -g @wwlib/aflt         # or: npm install -g github:wwlib/aflt
curl https://cursor.com/install -fsS | bash
export PATH="$HOME/.local/bin:$PATH"
cursor-agent status
aflt doctor --strict
aflt --interactive --view wizard   # pick Cursor when asked which agent
# or, hello-aflt from the CLI:
# mkdir -p ~/tmp/td && cd ~/tmp/td && "$(npm root -g)/@wwlib/aflt/examples/loops/hello-aflt/install.sh"
# git init -b main && git add -A && git commit -m "Seed hello-aflt"
# export AGENTFLEET_ENGINE=cursor
# aflt space create td-cursor
# aflt --space td-cursor loop run .agentfleet/loop.json
# another terminal (then open http://127.0.0.1:8787/?space=td-cursor):
# aflt dashboard --port 8787
```
