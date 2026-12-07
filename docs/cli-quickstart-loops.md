# Kick off loop development from the CLI (no assistant)

Copy-paste paths for a **fresh Mac**: install AgentFleet, sign in to an engine, run the **hello-aflt** tile-dungeon loop, and watch it in the dashboard. Aligned with [tutorial/01-install.md](tutorial/01-install.md), [SETUP.md](SETUP.md), and [tutorial/09-loops.md](tutorial/09-loops.md).

Self-improve loop (worktree + verify tiers): [self-improve-runbook.md](self-improve-runbook.md).

## 1. Install aflt

```bash
# npm install -g aflt → 404 until publish; use GitHub:
npm install -g github:wwlib/aflt

# Contributors:
# git clone https://github.com/wwlib/aflt.git ~/github/wwlib/aflt && cd … && npm link
# or: npm install -g .
# or: ln -sfn "$(pwd)/bin/af.js" ~/.local/bin/{aflt,af,agentfleet}
```

Ensure the npm global bin dir and `~/.local/bin` are on `PATH` (`which aflt`).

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

### Copilot (recommended for hello-aflt)

```bash
npm install -g @github/copilot
copilot
# complete browser / device sign-in
```

### Cursor

```bash
curl https://cursor.com/install -fsS | bash
cursor-agent status
```

### Preflight

```bash
aflt doctor --strict
```

## 3. Model selection

Precedence for loop workers: phase `model` → definition `model` → `COPILOT_MODEL` (Copilot only) → `config.json` `defaultModel`. Example:

```bash
export COPILOT_MODEL=claude-sonnet-5.5   # any model your Copilot plan offers; `auto` when the account default is unavailable
# or set "model" on the loop JSON / phase
```

Model ids come from the engine, not from aflt. See what an engine offers, and
change the model of a loop that is already running:

```bash
aflt models --engine cursor            # ids from `cursor-agent models` (saved for 24 h; --refresh asks again)
aflt models --engine copilot           # Copilot has no list command: known ids, checked when you save one
aflt loop model hello-aflt claude-sonnet-5.5          # checked with the engine, then used from the next phase
aflt loop model hello-aflt gpt-5.2 --phase m3         # only phase m3
aflt loop model hello-aflt claude-opus-5-5-high --engine cursor   # switch engine too
aflt loop model hello-aflt                            # show the current model
```

Cursor and Copilot name the same model differently (`claude-opus-5-5-high` on
Cursor, `claude-opus-5.5` on Copilot). An id the engine does not know is refused
with a "Did you mean …?" suggestion; `--no-check` saves it anyway. `aflt loop
init --model` and `aflt wizard --set model=` run the same check. If a phase
still falls back to Auto at run time, `aflt loop status` shows a warning such
as `m0 used Auto; claude-opus-5.5 isn't available`.

## 4. Empty repo + isolated space

```bash
mkdir -p ~/tmp/td && cd ~/tmp/td
git init -b main
aflt space create td-copilot
export AGENTFLEET_ENGINE=copilot
```

Pass `--space td-copilot` on each `aflt` command for this space (or let `aflt
init` record `"space"` in the project's `.agentfleet.json`, after which commands
run from the project folder pick it up). The `AFLT_SPACE` environment variable
is no longer used.

## 5. Validate and run hello-aflt (from scratch)

Default **hello-aflt** is docs-only: no game code or HTML in the seed. The loop,
prompts, and checks live under `.agentfleet/` inside your project folder.
`plannedPhaseGate: "none"` is intentional (improve phases need no approval gate).

Replace `AFLT_HOME` with your clone path.

```bash
AFLT_HOME=~/github/wwlib/aflt
mkdir -p ~/aflt-projects/td && cd ~/aflt-projects/td
"$AFLT_HOME/examples/loops/hello-aflt/install.sh"
# or: cp -R "$AFLT_HOME/examples/loops/hello-aflt/seed/." .
git init -b main && git add -A && git commit -m "Seed hello-aflt"
# --space is required for loop run unless the project .agentfleet.json records space (e.g. after aflt init)

aflt --space td-copilot loop validate .agentfleet/loop.json --json
aflt --space td-copilot loop run .agentfleet/loop.json --dry-run --json
aflt --space td-copilot loop run .agentfleet/loop.json
```

The first phase, `seed-docs`, is a script phase (no AI call) that checks the repo
holds only the seed. M0 is a real agent build from `SPEC.md`, checked by
`.agentfleet/checks/m0-check.cjs`.

### Background (no dashboard needed)

Prefer this or **tmux** for unattended runs — not `nohup`.

```bash
aflt --space td-copilot loop start .agentfleet/loop.json --json   # starts a background runner; safe to repeat
aflt --interactive                                               # watch it (optional; shows every project)
```

The runner logs to `<home>/logs/loop-<name>.log`.

Then `aflt loop status hello-aflt --json`, `loop resume` / `loop approve` from
the project dir (auto-space when `AGENTFLEET_HOME` is unset). **`loop pause`**
and **`loop stop`** need `--space` when the loop lives in a named space (e.g.
`aflt --space td-copilot loop stop hello-aflt`).

### Non-default: copy M0 in with a script (`hello-aflt-seeded`)

[`examples/loops/hello-aflt-seeded/`](../examples/loops/hello-aflt-seeded/README.md) —
`aflt loop run "$AFLT_HOME/examples/loops/hello-aflt-seeded/hello-aflt.json"` from an
empty `git init` repo (M0 = `seed-m0.js`, no AI call).

## 6. Watch the dashboard

```bash
aflt dashboard --serve --port 8787
```

Open `http://127.0.0.1:8787/?space=td-copilot` → Loops tab (or pick the space in the Space dropdown). Each loop has a **Making of** button (`http://127.0.0.1:8787/making-of/hello-aflt?space=td-copilot`). If another dashboard already listens on 8787 (for example another named space’s serve), pass a free `--port`; each named space also records its own port (`aflt space ls`).

![Loops tab: hello-aflt completed with eval scores per phase](images/dashboard-loops.png)

History shows the loop master with one session per phase:

![History tab: the loop master and its phase sessions](images/dashboard-history-loop.png)

The game itself runs from the game repo (`npm start`, default `http://127.0.0.1:8792/`; `?seed=42` gives a repeatable map):

![The tile dungeon built by hello-aflt](images/tile-dungeon-scratch.png)

## 7. See exactly how it was built (making of)

After (or during) a run, one command writes a self-contained page with every AI call in order — the prompt, the reply, reasoning, every tool call with its result, tokens, and Copilot AI credits / dollars as Copilot recorded them — plus every commit in the game repo with its phase, files and diff, the M0 seed files, files changed per phase, eval outputs and the final build:

```bash
aflt --space td-copilot making-of hello-aflt
# → ~/.agentfleet/spaces/td-copilot/loops/hello-aflt/making-of.html (open it in a browser)

aflt --space td-copilot making-of hello-aflt --out ~/Desktop/hello-aflt-making-of.html \
  --build-url http://127.0.0.1:8792/          # link the playable build
aflt --space td-copilot making-of hello-aflt --serve --port 8797   # live page + raw diffs
aflt --space td-copilot making-of hello-aflt --out site/making-of.html --with-files
# → site/making-of.html + site/making-of-files/ (every commit diff and seed/eval/tracked file
#   as a small HTML page, all linked) for any static host
aflt --space td-copilot making-of hello-aflt --json    # summary: calls, tokens, credits/$, commits
```

During a run the page is a snapshot of that moment (reload for newer calls). A running Cursor step's calls appear as the engine makes them (aflt appends its stream-json events as they arrive and rebuilds the call list every few seconds), and the running step says `working · last output 2 min ago`, or `no output for 12 min` after 10 quiet minutes (the step is still running; the engine idle timeout, 15 minutes by default, is what ends it). Tokens for a Cursor run arrive when that run ends, because Cursor reports them once.

The top of the page: totals, a phase timeline and one row per phase with calls, tokens, credits, dollars, wall time and its commit. Copilot run:

![Making-of summary for a Copilot hello-aflt run with credits and dollars per phase](images/making-of-copilot-costs.png)

Below that, every call in order; expand one to see what was new in the request, what the model returned (text and tool calls with results) and its token and credit table:

![An expanded call: tool calls, results and the per-call token table](images/making-of-call.png)

Then every commit with its phase, size and the calls that produced it, followed by PRs and artifacts (final tree, seed inputs, files per phase):

![Commits with phase, files changed and linked calls](images/making-of-commits.png)

What aflt records for this (per phase session, `$AGENTFLEET_HOME/runs/<session>/`):

| File | Contents |
|------|----------|
| `engine/copilot-<chatId>.events.jsonl` | Copy of Copilot's own session log (messages, tool calls + results, per-call usage and AI credits) |
| `engine/cursor-<chatId>-<time>.stream.jsonl` | Every Cursor `--output-format stream-json` event (loop phases now run Cursor in stream-json) |
| `engine/cursor-<chatId>.transcript.jsonl` | Copy of Cursor's agent transcript |
| `calls.jsonl` | One normalized line per model call: `phase, index, timestamp, engine, model, input, output, toolCalls, tokens, cost, costBasis` |
| `session-context.json` | System prompt(s), runtime instructions, tool-definition size — once per session |
| `usage-summary.json` | Token rollup; a headless run is counted once (Copilot `credits` / `usd` + `costBasis` when reported) |

Costs are never estimated: Copilot credits come from its usage records (1e9 nano-AIU = 1 credit = $0.01); Cursor reports tokens per run and no cost, so its page shows tokens only.

---

## Copilot one block

```bash
git clone https://github.com/wwlib/aflt.git ~/github/wwlib/aflt
cd ~/github/wwlib/aflt && npm link
npm install -g @github/copilot && copilot
export PATH="$HOME/.local/bin:$PATH"
aflt doctor --strict
mkdir -p ~/tmp/td && cd ~/tmp/td && ~/github/wwlib/aflt/examples/loops/hello-aflt/install.sh
git init -b main && git add -A && git commit -m "Seed hello-aflt"
export AGENTFLEET_ENGINE=copilot
# optional: export COPILOT_MODEL=...
aflt space create td-copilot
aflt --space td-copilot loop run .agentfleet/loop.json
# another terminal (then open http://127.0.0.1:8787/?space=td-copilot):
aflt dashboard --serve --port 8787
```

## Cursor one block

```bash
git clone https://github.com/wwlib/aflt.git ~/github/wwlib/aflt
cd ~/github/wwlib/aflt && npm link
curl https://cursor.com/install -fsS | bash
export PATH="$HOME/.local/bin:$PATH"
cursor-agent status
aflt doctor --strict
mkdir -p ~/tmp/td && cd ~/tmp/td && ~/github/wwlib/aflt/examples/loops/hello-aflt/install.sh
git init -b main && git add -A && git commit -m "Seed hello-aflt"
export AGENTFLEET_ENGINE=cursor
aflt space create td-cursor
aflt --space td-cursor loop run .agentfleet/loop.json
# another terminal (then open http://127.0.0.1:8787/?space=td-cursor):
aflt dashboard --serve --port 8787
```