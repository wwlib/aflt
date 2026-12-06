# Wizard recipes

Multi-step project wizards for `aflt --interactive` (Wizard view: `4` or `w`) and the headless preview CLI.

## Locations

| Source | Path |
|--------|------|
| Built-in | `lib/interactive/recipes/<id>/recipe.json` (shipped with the package) |
| User | `$AGENTFLEET_HOME/recipes/` and `~/.agentfleet/recipes/` |

Built-in recipes today: **`quick-example`** (short try-the-wizard loop: two build phases for a tiny Node CLI) and **`retro-rpg-example`** (longer tile-RPG loop). A user recipe with the **same `name`** replaces the built-in entry in listings (invalid JSON is shown as `INVALID` and does not crash the TUI).

## Recipe shape

```json
{
  "name": "hello-example",
  "title": "Hello example",
  "description": "What this wizard does",
  "variables": [
    { "name": "dir", "label": "Output dir", "type": "path", "default": "~/tmp/hello" },
    { "name": "engine", "label": "Engine", "type": "engine", "default": "cursor" },
    { "name": "model", "label": "Loop model", "type": "model", "default": "auto" },
    { "name": "yes", "label": "Confirm", "type": "bool", "default": true }
  ],
  "derived": [
    { "name": "outFile", "template": "{dir}/SPEC.md" }
  ],
  "steps": [
    {
      "id": "write",
      "title": "Write spec",
      "kind": "command",
      "cwd": "{dir}",
      "command": "mkdir -p {dir} && echo '# Hello' > {dir}/SPEC.md"
    }
  ]
}
```

### Variable types

`path`, `string`, `port`, `tokenBudget`, `budgetLimit`, `model`, `engine`, `choice`, `bool` — optional `validation.regex`, `validation.min`, `validation.choices`.

`tokenBudget` and `budgetLimit` both accept `unlimited` (the default for recipes that offer them) or a positive integer. They are meant for optional `budget` caps (`maxTokens`, `maxPhases`, `maxHours`, `maxRuns`). With `unlimited`, the recipe writes the word `"unlimited"` into loop.json (patch type `numberOrUnlimited`) so the choice is recorded rather than the field going missing. The TUI shows `unlimited` as **no limits**.

`model` variables use per-engine pick lists with free-text override in the TUI (`/` or `e` on the model field). The lists come from the engine (`lib/engine-models.js`: the saved `cursor-agent models` / `opencode models` list, or Copilot's known ids), never from the recipe. A recipe gives only a default model (the `model` variable's `default`, usually `auto`). Older recipes with a top-level `models: { <engine>: [...] }` map still load; the map is not used to accept or refuse ids (Copilot ids in it are offered as suggestions; for Cursor/OpenCode only ids the engine listed are offered). A model id is checked against the engine chosen in the current values, so `claude-opus-5.5` is accepted for Copilot and refused for Cursor with "Did you mean claude-opus-5-5-high?". `aflt wizard <recipe> --set model=<id>` checks the id with the engine before anything runs; `--no-check` skips that. Changing `engine` keeps a custom model or list selection when it still applies; otherwise the default for that engine is used (Cursor and the built-in recipe default to `auto`).

Derived variables are resolved from templates after prompts (e.g. `{spaceConfig}` is filled from the project/space name).

Optional top-level **`loopInitVars`**: array of variable names to pass through to every resolved `aflt loop init` command as repeatable `--var k=v` flags (generic; the core does not special-case any name). When omitted, all `variables[].name` values are passed. When the recipe has no variables (or `loopInitVars` is empty), loop-init commands are unchanged.

`aflt init` commands that include a resolved `{project}` always get an explicit `--space {project}` at resolve time when missing, so a Wizard/TUI started under another ambient space still creates and binds the project's own space.

`config-edit` patches may use dotted paths (e.g. `budget.maxTokens`, `budget.maxPhases`) and `patchTypes` of `numberOrUnlimited` (value `unlimited` / empty / `0` writes the string `"unlimited"`, replacing any kickoff-invented cap; this is what the built-in recipes use), or the older `numberOrUnset` / `tokens` (same values **delete** the key). Optional `normalizePhaseGates: "{plannedPhaseGate}"` clears phase-level `gate: "approve"` (including on `type: "plan-next"` planner phases) when the resolved value is `none`, so an unattended / Do-not-disturb choice cannot sit at `loop.gate.waiting`. When the value is `approve`, phase gates are left alone.

Choice variables may set `choiceLabels` (map of stored value → UI label). The built-in default for `plannedPhaseGate` is `none`, shown as **Do not disturb (never wait for approval)**; budget caps (`maxTokens`, `maxPhases`, `maxHours`, `maxRuns`) default to `unlimited`, shown as **no limits**.

### Step kinds

| Kind | Purpose |
|------|---------|
| `edit-file` | Optional `seedFrom` (copy if missing only; warn if an existing file differs from the seed), then `$EDITOR` |
| `command` | Shell command(s); `commits: true` needs `y` before `git commit` |
| `aflt` | Same as `command` but `aflt …` is rewritten to `node <installed-package>/bin/af.js …` at resolve time (TUI and dry-run preview) |
| `config-edit` | JSON patch (dotted paths; `patchTypes` for `bool` / `numberOrUnlimited` / `numberOrUnset`); file must exist unless step sets `createIfMissing: true` (default **off**; creates parent dirs + JSON with only patched keys) |
| `review-gate` | Checklist + `checks` (see below) + optional file paths |
| `choice` | User picks one of several `options[].command` |
| `ensure-dashboard` | Reuse any live `aflt dashboard --serve` with `?space={space}` (or start one unbound serve if none is running); prints the dashboard URL |

`git push` is refused unless the step sets `allowPush: true` and is confirmed.

## Review-gate check names

| Name | Params | Levels |
|------|--------|--------|
| `loopJsonPlannedPhaseGate` | `equals` (default `approve`; recipes often pass `{plannedPhaseGate}`) | pass/fail |
| `allowPushFalse` | | pass/fail |
| `protectedPathsInclude` | `paths[]` (checks `protected.paths`) | pass/fail |
| `budgetAtLeast` | `maxPhases`, `maxRuns`, `maxHours` (floors; omitted / unlimited caps pass as **no limits**) | pass/warn |
| `everyPhaseEvalCommandNonEmpty` | | pass/fail/warn |
| `phaseCount` | `exact` or `about` (counts `mN` build phases only, including short descriptive ids like `m0-init`; missing eval/plan-next fails) | pass/fail |
| `specMentions` | `keywords[]` | pass/warn only |

## Interactive TUI (Wizard view)

See [interactive-tui.md](interactive-tui.md) for global keys (`Tab` cycles Fleet → Loops → Alerts → Wizard; `b`/`h`/`H` prefs flash). Wizard-specific highlights:

- **Variables:** text fields use literal typing with `Enter`/`Esc`/`Backspace`; resolved preview fills the preview pane (no inner title).
- **Steps:** `r`/`s` and failure `r`/`s`/`a` apply to the selected or failed step id; declining commit confirm does not mark a step running.
- **Review gate:** tick all checklist items, `r` runs checks; if checks fail, `y` overrides after all items are ticked; `[`/`]` change step while the gate is pending; after the gate completes, `j`/`k` move steps again.
- **Detail / output:** `PageUp`/`PageDown` or `{`/`}` scroll Detail; `f` toggles output follow (tail when on). Step explanations substitute `{variable}` placeholders from resolved values. The `(aflt steps run via node bin/af.js)` note appears only on `aflt` steps.

## State file

Resume data: `$AGENTFLEET_HOME/wizard-state/<recipe>-<hash>.json` (atomic write). The wizard offers resume when a matching file exists.

## CLI preview

```bash
aflt wizard --list
aflt wizard quick-example --dry-run --print
aflt wizard quick-example --set project=my-cli --print --json
aflt wizard retro-rpg-example --dry-run --print
aflt wizard retro-rpg-example --set project=my-game --print --json
```

`--print` / `--dry-run` never execute steps or create project directories.