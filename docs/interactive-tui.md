# `aflt --interactive` terminal UI

Optional terminal UI built with [neo-blessed](https://www.npmjs.com/package/neo-blessed) (optional dependency).

## Install

From the aflt package directory:

```bash
npm i neo-blessed
```

## Launch

Requires a TTY and a named space (same rules as other commands):

```bash
aflt --space myspace --interactive
aflt --space myspace --interactive --view loops --select my-loop
```

`--view fleet|loops|alerts` picks the first view; `--select NAME` selects that loop in the Loops view. `-i` is **not** the TUI flag (it remains the resume/import picker).

## Views

| Key | View |
|-----|------|
| `Tab` (cycles) or `1` | Fleet (sessions) |
| `2` | Loops |
| `3` | Alerts |

There is no Wizard tab any more. **`n`** (also `w` or `4`) starts something new: the terminal is handed to the start flow (below), which asks *A loop from a recipe* or *A one-off task*. A one-off task starts a headless run with your prompt; a loop opens the Loops view with the new loop selected (in the new project's space, the live view reopens there).

## Starting a loop (`aflt wizard`)

`aflt wizard [recipe]` on a terminal runs a short question flow built with [@clack/prompts](https://www.npmjs.com/package/@clack/prompts) (optional dependency; without it the command prints an install hint):

```bash
npm i @clack/prompts
aflt wizard                      # pick a recipe
aflt wizard quick-example        # skip the recipe question
aflt wizard quick-example --set model=gpt-5
```

1. **Which recipe?** — skipped when you name one. Built-ins: `quick-example`, `retro-rpg-example`; your own in `~/.agentfleet/recipes/` (see [wizard-recipes.md](wizard-recipes.md)).
2. **Which model?** — the one question asked by default. The list comes from the recipe's engine (`cursor-agent models` / `opencode models`, or Copilot's known ids). Type to filter (`opus 5.5` finds `claude-opus-5-5-high`); *All N models…* shows the full list; a typed id that is not listed can be used as is and is checked with the engine first. A rejected id is shown with the engine's message and a *did you mean* suggestion; it is never accepted or swapped silently. *Use Copilot or OpenCode instead…* switches the engine.
3. **Summary** — every other setting as a plain line (folder, AI, approvals, tools, limits, git, brief) with **Start** / **Change a setting…** / **Cancel**. Changing a setting returns to the summary.
4. **Progress** — one line per step while the steps run in the background (no per-step keys). The plan check runs by itself; when it finds a problem you get *Write the plan again* / *Start anyway* / *Open the plan in your editor* / *Show the full log* / *Stop here*. Problems that could push code or let the AI change its own tests cannot be skipped.
5. **Live view** — `aflt --interactive --view loops --select <loop>` opens with the new loop selected.

Every question is a visible prompt; `Esc` goes back one question (from the first one it cancels). Recipes may add questions with `"ask": true` on a variable.

**Rerunning.** Progress is saved per recipe and project folder under `~/.agentfleet/wizard-state/` and keeps step results only, never answers. Run `aflt wizard` again with the same recipe and folder and it picks up from the step that failed; finished steps are never repeated (the project folder, commits, the loop file and the loop itself). Answers always come from the current summary; if a changed answer affects a finished step, the summary says it runs again with the new settings. When the folder already holds a finished project the flow offers *Watch it*, *Start a new one as <name>-2*, or *Change a setting…*.

The start flow never pushes unless a recipe step sets `allowPush: true` (the summary's git line says so). Local commits are covered by the summary's *Makes local commits; never pushes* line. `aflt` steps run `node <package>/bin/af.js …` (same CLI as your install) in the project's own space.

Non-TTY (unchanged): `aflt wizard --list [--json]`, `aflt wizard quick-example --dry-run --print [--json]`, `--set name=value`.

## Fleet / other views

| Key | Action |
|-----|--------|
| `j` / `k` or arrows | Move selection |
| `Enter` | Session detail (Fleet) |
| `Esc` / `Backspace` | Back to list |
| `f` | Toggle log follow (detail) |
| `o` | Focus session in Herdr (background) |
| `n` / `w` / `4` | Start something new (a loop from a recipe, or a one-off task) |
| `m` | Send follow-up message (confirm) |
| `r` | Resume in Herdr (confirm) |
| `x` | Stop session (confirm) |
| `y` | Confirm pending action |
| `n` / `N` | Cancel confirm |
| `R` | Refresh snapshot now |
| `a` | Acknowledge selected alert |
| `A` | Clear all alerts |
| Status bar | Local **`HH:MM:SS`** time from snapshot `generatedAt` |
| `b` / `h` / `H` | Toggle bell / alert highlight / alert count (flash confirms) |
| `h` | Toggle alert row highlight |
| `H` | Toggle alert count in status bar |
| `?` | Help overlay |
| `q` / `Ctrl-C` | Quit |

State collection runs in a worker thread so key handling stays responsive. Herdr is re-probed at most every 10 seconds inside the worker.