# Wizard recipes

Recipes drive `aflt wizard [recipe]`: on a terminal it asks a few questions (the recipe, then the model), shows every other setting as a summary, then runs the steps headless and opens the live view with the new loop selected. `n` in `aflt --interactive` runs the same flow. Without a terminal, `--list` and `--print` / `--dry-run` preview recipes. See [interactive-tui.md](interactive-tui.md#starting-a-loop-aflt-wizard).

## Locations

| Source | Path |
|--------|------|
| Built-in | `lib/interactive/recipes/<id>/recipe.json` (shipped with the package) |
| User | `$AGENTFLEET_HOME/recipes/` and `~/.agentfleet/recipes/` |

Built-in recipes today: **`quick-example`** (short try-the-wizard loop: two build phases for a tiny Node CLI) and **`retro-rpg-example`** (longer tile-RPG loop). A user recipe with the **same `name`** replaces the built-in entry in listings (invalid JSON is shown as `INVALID` and does not stop the wizard).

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

`tokenBudget` and `budgetLimit` both accept `unlimited` (the default for recipes that offer them) or a positive integer. They are meant for optional `budget` caps (`maxTokens`, `maxPhases`, `maxHours`, `maxRuns`). With `unlimited`, the recipe writes the word `"unlimited"` into loop.json (patch type `numberOrUnlimited`) so the choice is recorded rather than the field going missing. The summary shows `unlimited` as **None; stops when the plan is done**.

`model` variables are the one question the start flow asks by default; any variable can opt in with `"ask": true` (then it is asked before the summary instead of only being changeable from it). There is one model value per recipe: it goes into `aflt loop init --model`, the space config and the loop file. The model question lists ids per engine and accepts a typed id after an engine check. The lists come from the engine (`lib/engine-models.js`: the saved `cursor-agent models` / `opencode models` list, or Copilot's known ids), never from the recipe. A recipe gives only a default model (the `model` variable's `default`, usually `auto`). Older recipes with a top-level `models: { <engine>: [...] }` map still load; the map is not used to accept or refuse ids (Copilot ids in it are offered as suggestions; for Cursor/OpenCode only ids the engine listed are offered). A model id is checked against the engine chosen in the current values, so `claude-opus-5.5` is accepted for Copilot and refused for Cursor with "Did you mean claude-opus-5-5-high?". `aflt wizard <recipe> --set model=<id>` checks the id with the engine before anything runs; `--no-check` skips that. Changing the engine in the start flow resets the model to `auto` (a model id from one engine never carries over to another).

Derived variables are resolved from templates after prompts (e.g. `{spaceConfig}` is filled from the project/space name).

Optional top-level **`loopInitVars`**: array of variable names to pass through to every resolved `aflt loop init` command as repeatable `--var k=v` flags (generic; the core does not special-case any name). When omitted, all `variables[].name` values are passed. When the recipe has no variables (or `loopInitVars` is empty), loop-init commands are unchanged.

`aflt init` commands that include a resolved `{project}` always get an explicit `--space {project}` at resolve time when missing, so a wizard started under another ambient space still creates and binds the project's own space.

`config-edit` patches may use dotted paths (e.g. `budget.maxTokens`, `budget.maxPhases`) and `patchTypes` of `numberOrUnlimited` (value `unlimited` / empty / `0` writes the string `"unlimited"`, replacing any kickoff-invented cap; this is what the built-in recipes use), or the older `numberOrUnset` / `tokens` (same values **delete** the key). Optional `normalizePhaseGates: "{plannedPhaseGate}"` clears phase-level `gate: "approve"` (including on `type: "plan-next"` planner phases) when the resolved value is `none`, so an unattended / Do-not-disturb choice cannot sit at `loop.gate.waiting`. When the value is `approve`, phase gates are left alone.

Choice variables may set `choiceLabels` (map of stored value → UI label). The built-in default for `plannedPhaseGate` is `none`, shown as **Do not disturb (never wait for approval)**; budget caps (`maxTokens`, `maxPhases`, `maxHours`, `maxRuns`) default to `unlimited`, shown as **no limits**.

### Step kinds

How the start flow runs each kind (headless, no per-step keys):

| Kind | Purpose |
|------|---------|
| `edit-file` | Copies `seedFrom` if the file is missing (never overwrites). Editing is a summary option (*Change a setting… → Brief → Open the brief in your editor*), not a step |
| `command` | Shell command(s). `commits: true` is covered by the summary's *Makes local commits* line. A `git commit` with nothing new to commit is skipped |
| `aflt` | Same as `command` but `aflt …` is rewritten to `node <installed-package>/bin/af.js …`. Commands with `--dry-run` are previews and are left out. `aflt init` is skipped when the project folder already exists |
| `config-edit` | JSON patch (dotted paths; `patchTypes` for `bool` / `numberOrUnlimited` / `numberOrUnset`); file must exist unless step sets `createIfMissing: true` (default **off**; creates parent dirs + JSON with only patched keys). A patch of `.agentfleet/loop.json` also gets the summary's model |
| `review-gate` | Its `checks` (see below) run by themselves; a failed check opens the failure prompt (*Write the plan again* / *Start anyway* / editor / log / stop). `allowPushFalse` and `protectedPathsInclude` failures cannot be skipped |
| `choice` | The option that runs `aflt loop start` is used (it starts a background runner and does nothing when the loop is already running). Other choices are asked as a question |
| `ensure-dashboard` | Skipped: aflt starts its own loop runner |

A step may set `"progress": { "running": "…", "done": "…", "hint": "…" }` (or a plain string) for its progress line; built-in step ids and common commands already have plain labels.

`git push` is refused unless the step sets `allowPush: true`; the summary's git line then says the recipe may push.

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

## Saved progress

`~/.agentfleet/wizard-state/progress-<recipe>-<hash of the project folder>.json` (atomic write) records each step's result and a fingerprint of the resolved step, never the answers. Rerunning `aflt wizard` for the same recipe and folder continues from the failed step and skips every finished step whose fingerprint still matches; a step whose resolved inputs changed (for example a new model) runs again with the new values, and the summary says so first. The full output of each run is in the `.log` file next to it (*Show the full log*).

`aflt loop init` is idempotent too: with the same answers (engine, models, `--var` values, SPEC.md / AGENTS.md / guidance) and an existing loop file it does nothing, and a redraft reuses the project's `loop-init-<name>` session instead of adding a second one.

## CLI preview

```bash
aflt wizard --list
aflt wizard quick-example --dry-run --print
aflt wizard quick-example --set project=my-cli --print --json
aflt wizard retro-rpg-example --dry-run --print
aflt wizard retro-rpg-example --set project=my-game --print --json
```

`--print` / `--dry-run` never execute steps or create project directories.