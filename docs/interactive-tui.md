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
| `Tab` or `1` | Fleet (sessions) |
| `2` | Loops |
| `3` | Alerts |
| `4` or `w` | Wizard (multi-step project recipes) |

## Wizard

Project wizards walk through data-driven recipes (built-in under `lib/interactive/recipes/`, plus user recipes in `$AGENTFLEET_HOME/recipes/` and `~/.agentfleet/recipes/`). See [wizard-recipes.md](wizard-recipes.md).

Flow:

1. **Picker** — choose a recipe (`j`/`k`, `Enter`). `q` exits the interactive UI.
2. **Variables** — split layout: scrollable variable list (label, current value, type) with `>` on the selected row; field hints or model/engine pick lists in the side pane when open; truncated resolved JSON in the bottom preview pane. If a saved state file exists for this recipe + variables, you are asked **Resume previous progress? (`y`/`n`)** before continuing. `r` continues to steps when everything validates.
3. **Steps** — split view: step list, detail (commands, review checklist, commit preview), and a **streaming output** pane. `r` runs the selected step; failed steps offer **`r` retry**, **`s` skip**, **`a` abort**.

State persists under `$AGENTFLEET_HOME/wizard-state/` (atomic write; declining resume keeps the old file until a new run overwrites it). The wizard never runs `git push` unless a step sets `allowPush: true` and you confirm. Steps with `commits: true` show the exact `git` command(s) and cwd; press **`y`** to run once.

`aflt` step kinds spawn `node <package>/bin/af.js …` (same CLI as your install).

Non-TTY: `aflt wizard --list`, `aflt wizard <recipe> --dry-run --print [--json]`.

### Wizard keybindings (by phase)

Press **`?`** in Wizard view for phase-specific help in the overlay.

| Phase | Keys |
|-------|------|
| Picker | `j`/`k` move · `Enter` select · `q` quit interactive |
| Variables | `j`/`k` move field · `Space`/`t` toggle bool · `Enter` open model/engine list or edit string/path/port · `e` edit text · `/` or `e` model free text when on **model** · `r` continue · `Esc`/`q` back to picker |
| Model list | Label: *Which model should the loop use?* · `j`/`k` · `Enter` accept · `/`/`e` free text · `Esc` cancel |
| Engine list | `j`/`k` · `Enter` accept (refreshes model list; keeps custom model or resets to default if invalid) |
| Steps | `j`/`k` · `r` run · `s` skip · `e` edit command (this run only) · `f` output follow toggle · `x` cancel child · `Esc`/`q` picker |
| Choice step | `j`/`k` option · `Enter` run |
| Review gate | `j`/`k` checklist focus · `Space`/`t` toggle item · `v` file pane · `r`/`Enter` continue when all ticked · `y` override after failures (warn-only checks never block) |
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
| `b` | Toggle terminal bell on new alerts |
| `h` | Toggle alert row highlight |
| `H` | Toggle alert count in status bar |
| `?` | Help overlay |
| `q` / `Ctrl-C` | Quit |

State collection runs in a worker thread so key handling stays responsive. Herdr is re-probed at most every 10 seconds inside the worker.