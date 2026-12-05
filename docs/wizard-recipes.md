# Wizard recipes

Multi-step project wizards for `aflt --interactive` (Wizard view: `4` or `w`) and the headless preview CLI.

## Locations

| Source | Path |
|--------|------|
| Built-in | `lib/interactive/recipes/<id>/recipe.json` (shipped with the package) |
| User | `$AGENTFLEET_HOME/recipes/` and `~/.agentfleet/recipes/` |

A user recipe with the **same `name`** replaces the built-in entry in listings (invalid JSON is shown as `INVALID` and does not crash the TUI).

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

`path`, `string`, `port`, `model`, `engine`, `choice`, `bool` — optional `validation.regex`, `validation.min`, `validation.choices`.

`model` variables use per-engine pick lists (from `lib/loop-init` defaults plus fallbacks) with free-text override in the TUI (`/` or `e` on the model field). Changing `engine` keeps a custom model or list selection when it still applies; otherwise the default for that engine is used (Cursor and the built-in recipe default to `auto`).

Derived variables are resolved from templates after prompts (e.g. `{spaceConfig}` is filled from the project/space name).

### Step kinds

| Kind | Purpose |
|------|---------|
| `edit-file` | Optional `seedFrom` (copy if missing only), then `$EDITOR` |
| `command` | Shell command(s); `commits: true` needs `y` before `git commit` |
| `aflt` | Same as `command` but `aflt …` is rewritten to `node <installed-package>/bin/af.js …` at resolve time (TUI and dry-run preview) |
| `config-edit` | JSON patch (`patchTypes` for booleans); file must exist unless step sets `createIfMissing: true` (default **off**; creates parent dirs + JSON with only patched keys) |
| `review-gate` | Checklist + `checks` (see below) + optional file paths |
| `choice` | User picks one of several `options[].command` |
| `ensure-dashboard` | Start or verify a detached `aflt dashboard --serve` for `{space}` (loop scheduler); prints the dashboard URL (space port, not the game port) |

`git push` is refused unless the step sets `allowPush: true` and is confirmed.

## Review-gate check names

| Name | Params | Levels |
|------|--------|--------|
| `loopJsonPlannedPhaseGate` | `equals` (default `approve`; recipes often pass `{plannedPhaseGate}`) | pass/fail |
| `allowPushFalse` | | pass/fail |
| `protectedPathsInclude` | `paths[]` (checks `protected.paths`) | pass/fail |
| `budgetAtLeast` | `maxPhases`, `maxRuns`, `maxHours` | pass/warn |
| `everyPhaseEvalCommandNonEmpty` | | pass/fail/warn |
| `phaseCount` | `exact` or `about` (counts `mN` build phases only; missing eval/plan-next fails) | pass/fail |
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
aflt wizard retro-rpg-example --dry-run --print
aflt wizard retro-rpg-example --set project=my-game --print --json
```

`--print` / `--dry-run` never execute steps or create project directories.