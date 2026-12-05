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
```

`-i` is **not** the TUI flag (it remains the resume/import picker).

## Views

| Key | View |
|-----|------|
| `Tab` (cycles) or `1` | Fleet (sessions) |
| `2` | Loops |
| `3` | Alerts |
| `4` or `w` | Wizard (multi-step project recipes) |

## Wizard

Project wizards walk through data-driven recipes (built-in under `lib/interactive/recipes/`, plus user recipes in `$AGENTFLEET_HOME/recipes/` and `~/.agentfleet/recipes/`). Built-ins include `quick-example` (short CLI loop) and `retro-rpg-example`. See [wizard-recipes.md](wizard-recipes.md).

Flow:

1. **Picker** — choose a recipe (`j`/`k`, `Enter`). `q` exits the interactive UI.
2. **Variables** — split layout: scrollable variable list (label, current value, type) with `>` on the selected row; field hints or model/engine pick lists in the side pane when open; resolved JSON preview in the bottom pane (sized to the pane; box title only, no duplicate heading). Text entry: type literally, **`Enter`** save, **`Esc`** cancel, **`Backspace`** deletes. If a saved state file exists for this recipe + variables, you are asked **Resume previous progress? (`y`/`n`)** before continuing. `r` continues to steps when everything validates.
3. **Steps** — split view: step list, detail (commands with variables substituted, review gate, commit preview), and an **output** pane. `r` runs the selected step (not necessarily the machine cursor). Failed steps show **`r` retry** (failed step, even if selection moved), **`s` skip**, **`a` abort**; moving to another step clears the failure prompt. Empty Fleet/Loops/Alerts views show a short dim placeholder line.

State persists under `$AGENTFLEET_HOME/wizard-state/` (atomic write; declining resume keeps the old file until a new run overwrites it). The wizard never runs `git push` unless a step sets `allowPush: true` and you confirm. Steps with `commits: true` show the exact `git` command(s) and cwd; press **`y`** to run once.

`aflt` step kinds spawn `node <package>/bin/af.js …` (same CLI as your install).

Non-TTY: `aflt wizard --list`, `aflt wizard quick-example --dry-run --print [--json]` (or any recipe id).

### Wizard keybindings (by phase)

Press **`?`** in Wizard view for phase-specific help in the overlay.

| Phase | Keys |
|-------|------|
| Picker | `j`/`k` move · `Enter` select · `q` quit interactive |
| Variables | `j`/`k` move field · `Space`/`t` toggle bool · `Enter` open model/engine list or edit string/path/port · `e` edit text · `/` or `e` model free text when on **model** · `r` continue · `Esc`/`q` back to picker |
| Model list | Label: *Which model should the loop use?* · `j`/`k` · `Enter` accept · `/`/`e` free text · `Esc` cancel |
| Engine list | `j`/`k` · `Enter` accept (refreshes model list; keeps custom model or resets to default if invalid) |
| Steps | `Tab` cycle views · `j`/`k` · `r` run · `s` skip · `e` edit command (this run only) · `f` output **follow:on/off** (tail when on) · `PageUp`/`PageDown` or `{`/`}` scroll Detail · `x` cancel child · `Esc`/`q` picker |
| Choice step | `j`/`k` option · `Enter` run |
| Review gate (pending) | `j`/`k` checklist · `[`/`]` prev/next step · `Space`/`t` toggle · `v` file pane · `r` run checks (passes when all ticked) · `y` override once checks failed (**one `r`, then one `y`**) |
| Review gate (done) | `j`/`k` move step like any other step |
| Commit confirm | `y` run · `Esc`/`N` cancel |
| Failure | `r` retry · `s` skip · `a` abort |

`Ctrl-C` quits immediately and sends **SIGTERM** to any child started by the wizard.

## Fleet / other views

| Key | Action |
|-----|--------|
| `j` / `k` or arrows | Move selection |
| `Enter` | Session detail (Fleet) |
| `Esc` / `Backspace` | Back to list |
| `f` | Toggle log follow (detail) |
| `o` | Focus session in Herdr (background) |
| `n` | New headless `aflt run` (editor prompt) |
| `m` | Send follow-up message (confirm) |
| `r` | Resume in Herdr (confirm) |
| `x` | Stop session (confirm) |
| `y` | Confirm pending action |
| `N` | Cancel confirm |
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