# Model usage (`aflt usage`)

[← README](../../README.md)

`aflt usage` shows which models your agents ran, across **every** space, so you can see what is using up Cursor's "Other Models" quota (non-Cursor models such as Claude, GPT, Gemini or Grok run through the Cursor CLI). It is read-only: it never writes a registry, turns or usage file and takes no locks.

```bash
aflt usage                       # every space, rows per project with nested model rows
aflt usage --by model --since 7d
aflt usage --by bot --project my-app
aflt usage --space retro-rpg --json
aflt usage --space "(fleet root)"   # only the fleet root (~/.agentfleet); "root" works too
```

| Flag | Meaning |
|------|---------|
| `--space S` | Only this space. `(fleet root)` (or `root`) is the fleet root, which is not a space; `(external home)` is a home set from outside aflt that is neither. A named space always wins its own name, so a space called `root` or `default` is a normal space. `default`, `(default)` (fleet root) and `(AGENTFLEET_HOME)` (external home) are deprecated aliases, kept for scripts. An unknown name fails and lists the spaces. Here `--space` is a filter: `aflt --space S usage` and `aflt usage --space S` do the same, and neither selects a space. |
| `--project P` | Only this project (case-insensitive exact match; `(no project)` for sessions without one) |
| `--since X` | Runs at or after `30m`, `12h`, `7d`, `2w` ago, a date `YYYY-MM-DD` (local midnight) or an ISO timestamp. Runs whose time cannot be read are left out when `--since` is given. |
| `--by K` | `project` (one row per project, its spaces and model count), `bot` (one row per session title, with project @ space), `model` (one row per model and class, with engines). Default: project rows, each with model rows under it. |
| `--json` | `{ generatedAt, filters, spaces, rows, totals, classes, classifier, notes, warnings }`; unknown values are `null` |

## In the dashboard

`aflt dashboard` has a **Usage** tab next to History, Graph and Loops (`?view=usage` opens it). It shows the same report as `aflt usage` and reads it through the same code (`lib/model-usage.js`), so the two never disagree: the same columns, the `OTHER` / `own` / `?` / `copilot` / `opencode` markers, the **Cursor Other Models** subtotal, merged slug and display-name rows, and the `unknown` / `~` / `+` token rules. The filters at the top are the CLI flags: **Space** (`--space`), **Project** (`--project`), **Since** (`--since`: all time, 24 hours, 7 days, 30 days) and **Group by** (`--by`: project then model, project, bot, model). Usage covers every space, so the Space picker at the top of the page does not filter it. The view is read-only and refreshes every 15 seconds while it is open (a **Refresh** button forces it).

![Usage view of the dashboard](../images/dashboard-usage.png)

`GET /api/usage` (read-only) serves it. Query: `usageSpace` (the usage space filter; `space` is the dashboard's viewed space and never filters usage), `project`, `since`, `by` (`project`, `bot`, `model`), and `html=1` for a ready-made, escaped HTML fragment. The JSON is the `aflt usage --json` report plus a `display` object on every row and total (the CLI's token and duration strings, for example `~1.4K+`), `query`, and `choices` (`spaces`, `projects`). The dashboard's redaction applies to every string it serves, and home folder paths are left out. A bad `by` or `since`, or an unknown `usageSpace`, is `400` (an unknown space lists the known ones); anything but GET is `405`. Reports are cached per query: reused for a couple of seconds, then for as long as the size and modification time of every `sessions.json`, `config.json` and `turns.jsonl` are unchanged (at most a minute), so polling does not rescan every space.

## Where the numbers come from

Homes read: the fleet root `~/.agentfleet` (`(fleet root)`), each named space under `~/.agentfleet/spaces/`, and a home set from outside aflt that is neither (`(external home)`), each once (by resolved path). A home whose `sessions.json` cannot be read is skipped with a `warnings` entry.

For each session in each home, aflt reads `runs/<id>/turns.jsonl`. **A run is one recorded turn that is not already covered by a headless run.** A headless run (`aflt run`, a loop phase) records one `headless-run` turn for the whole engine invocation; turns imported later from the engine's own log (Cursor transcripts, Copilot `events.jsonl`) describe the same work and are skipped (`lib/usage.js` `coveredTurnIndexes`, the same rule as the session token rollups). Interactive turns with no headless run count one each.

What each backend records:

| Backend | Model | Tokens | Duration |
|---------|-------|--------|----------|
| Cursor headless (`aflt run`, loop phases) | engine-reported display name when present (`Claude Opus 5.5 300K High`), else the session's `--model` slug | reported (prompt incl. cache, response) | reported when Cursor gives it |
| Cursor interactive (transcripts) | usually none, so the session model | estimated from text length (`~`) or none | none |
| Copilot | engine-reported model | reported; credits / premium requests stay in the turn | sometimes |
| OpenCode | engine-reported model | reported | sometimes |

Model for a run = the turn's `usage.model`, else the session's `model`, else `(unrecorded)` (`modelSource` in records: `turn`, `session` or `null`). Project = the session's `project`, else `(no project)`; bot = the session title.

## Classes

| Class | Marker | Counted in |
|-------|--------|------------|
| `cursor-other`: a non-Cursor model run through Cursor | `OTHER` | **Cursor Other Models** subtotal |
| `cursor-own`: Cursor's own models (Composer, Auto) | `own` | its own subtotal |
| `cursor-unclassified`: a Cursor run whose model matches no pattern, or is unrecorded | `?` | its own subtotal (never guessed into the quota) |
| `other-backend`: Copilot or OpenCode | `copilot` / `opencode` | listed apart; **not** counted against Cursor Other Models |

A project or bot row shows `OTHER` when any of its runs is `cursor-other`, otherwise the markers of its runs (for example `own/copilot`).

This is an **approximate heuristic** on model names. Only engine `cursor` runs can count against the quota. A Cursor model name is lowercased, every run of non-alphanumerics becomes `-`, and it is split into tokens. A pattern matches when it equals a token or is the start of one (`gpt` matches `gpt-5.1-codex-high` and `gpt5`; `o3` matches `o3-mini` but not `foo3`; a pattern with dashes must match consecutive tokens). Cursor's own patterns are checked first.

Built-in lists (`lib/model-usage.js` `DEFAULT_CURSOR_OWN_MODELS`, `DEFAULT_OTHER_MODELS`):

- Cursor's own: `composer`, `auto`, `cursor-small`, `cursor`
- Other models: `claude`, `anthropic`, `opus`, `sonnet`, `haiku`, `gpt`, `codex`, `openai`, `o1`, `o3`, `o4`, `gemini`, `grok`, `xai`, `deepseek`, `kimi`, `llama`, `qwen`, `mistral`, `glm`, `minimax`

Change them in the fleet `config.json` (`~/.agentfleet/config.json`):

```json
{
  "usage": {
    "cursorOwnModels": ["my-cursor-model"],
    "otherModels": ["newvendor"],
    "mode": "extend"
  }
}
```

`"extend"` (default) adds the lists to the built-ins; `"replace"` swaps each list you give (a list you leave out keeps its built-ins). Entries that are not non-empty strings are ignored; a malformed config falls back to the built-ins. `--json` prints the effective lists under `classifier`.

## Reading the numbers

- Tokens are summed only over runs that recorded them. `unknown` (JSON `null`) means no run in the group recorded tokens; it is never shown as 0, and those runs still count.
- `~` before a number: the sum includes estimated tokens (`estimatedRuns`). `+` after it: some runs in the group have no token count (`unknownRuns`), so the real total is higher.
- Duration is summed over runs that report one (`durationKnownRuns`); `unknown` when none did, `+` when some did not.
- Each row and total carries `runs`, `knownRuns`, `unknownRuns`, `estimatedRuns`, `tokens { prompt, response, total }`, `durationMs`, `durationKnownRuns`, `firstAt`, `lastAt`.

## Known limitations

- Slug and display-name forms of one model are merged into one row: `claude-opus-5-5-high`, `claude-opus-5.5-300k-high` and `Claude Opus 5.5 300K High` all give the same key (lowercase, split on non-alphanumerics, drop a context-window size such as `300k` or `1m`; `canonicalModelKey` in `lib/model-usage.js`). The row is labelled with a recorded display name when there is one, else the most frequent recorded name. The merge is per engine, so a Copilot run of the same model stays in its own row, and it happens before the OTHER / own classification, so all variants share one class. `--json` model rows list the recorded names under `modelNames`. Names that differ in more than case, punctuation or context size (for example a display name that drops the effort word) are not merged.
- Interactive Cursor turns often have estimated tokens, or none, and no model of their own.
- Unrecorded models stay `?`; add a pattern only when you know what they were.
- Cursor's own rules decide what counts against "Other Models" (for example how `Auto` is billed, and per-plan quotas) and can change; this report does not read them.
- Tokens are not Cursor's quota unit. Use them to see which projects and models use the most, not to predict the quota.
- Copilot and OpenCode use their own quotas and are out of scope for the Cursor subtotal.

## Possible follow-ups

- Per-call counts from `runs/<id>/calls.jsonl` (loop phases record one line per model call).
- Per-bot and per-project trends over time in the dashboard Usage view.
