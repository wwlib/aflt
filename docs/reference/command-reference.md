# Command reference

[← README](../../README.md)

`aflt help` (or `aflt` with no args) prints the authoritative usage text. See also [AGENTS.md](../../AGENTS.md) "Commands and flags" for full flag lists.

## Command reference

<details>
<summary>All commands (purpose)</summary>

| Command | Purpose |
|---------|---------|
| `aflt --interactive` | Ink live view of every space, with its loops and chats nested under it (`--view loops\|alerts\|wizard`, `--select LOOP\|SPACE/LOOP`; `S` zips a whole space and deletes it, `R` restores a zipped one) |
| `aflt wizard` | Start flow from a recipe (TTY); `--list`, `--dry-run` / `--print` preview, `--set name=value` |
| `aflt init` | Create/onboard a project with git, a space, SPEC/AGENTS, and optional eval guidance |
| `aflt new` | Create + register + interactive launch |
| `aflt add` | Register existing chat / Copilot UUID |
| `aflt import` / `aflt import-file` | Discover local sessions / merge backup |
| `aflt ls` / `aflt sync` | List sessions / persist Herdr evidence |
| `aflt timeline` | Read-only project session tree |
| `aflt projects` | Read-only project↔repo mappings + validation |
| `aflt usage` | Read-only model usage across every space (runs, tokens, duration by project / bot / model); flags non-Cursor models run through Cursor and subtotals them as Cursor Other Models ([model usage](model-usage.md)) |
| `aflt dashboard` | Live activity UI (serves by default; `--serve` is an alias; a viewer that never starts loops) or SVG/HTML snapshot (`--snapshot <file> [--view graph\|history\|loops] [--loop NAME]`); its **Usage** view shows the data of `aflt usage` ([model usage](model-usage.md)) (≠ memory dashboard) |
| `aflt making-of` | Every AI call, commit, diff and artifact of a loop run (HTML; `--serve`, `--with-files`, `--json`) |
| `aflt turns backfill` | Import interactive turns into `runs/<id>/turns.jsonl` |
| `aflt memory` | Opt-in project-memory repo (init / sync / dashboard / config / doc / status; sync/config `--commit`/`--push`) |
| `aflt run` / `aflt log` | Headless prompt / last capture |
| `aflt spawn` / `aflt master` | Worker under master / bootstrap orchestrator |
| `aflt children` | List workers or summarize masters |
| `aflt wait` | Block until workers terminal |
| `aflt result` / `aflt tail` | Handoff file (`--json` / `--require-fresh`) / run log follow |
| `aflt send` / `aflt stop` | Continue chat or stop workers |
| `aflt docs` | Documentarian worker |
| `aflt msg` / `inbox` / `thread` | Task-scoped messaging |
| `aflt msg dispatch` | Resume sessions with unread `wake` messages (one-shot or `--watch`) |
| `aflt task` | Shared task list (`add` / `list` / `show` / `update` / `claim` / `done`) |
| `aflt mcp` / `aflt mcp install` | Stdio MCP server / merge engine MCP config |
| `aflt resume` / `aflt pick` | Resume one, pick, or `--all` |
| `aflt adopt` | Label/move live Herdr panes into session spaces |
| `aflt cwd` / `aflt set-cwd` | Show or change session folder |
| `aflt cursor` / `aflt copilot` / `aflt opencode` / `aflt engine` | Default engine get/set (`cursor` \| `copilot` \| `opencode`) |
| `aflt rename` / `aflt done` / `aflt note` | Metadata |
| `aflt archive` / `aflt unarchive` | **Deprecated** — registry soft-hide only; prefer `aflt space archive` (restorable zip) and `space rehome --archived` to migrate |
| `aflt rm` | Remove session(s) by exact id/title or TTY fuzzy pick (+ results/plans under the space home; keeps `runs/<id>/`) |
| `aflt purge` / `rm --purge` | Full delete (registry + runs/ + engine chat); dry-run unless `--apply` |
| `aflt orphans` | Scan orphans; selective `--purge --ids … [--apply]` |
| `aflt export` | Write registry JSON |
| `aflt which-backend` | Show auto-detected `resume --all` backend |
| `aflt setup` | Machine setup preview / `--apply` (opt-in `--herdr`, `--memory`) |
| `aflt herdr-templates` | Install Cursor/Copilot/OpenCode hc templates only |
| `aflt herdr-app install` / `status` | Install/report af-sessions panel + layout |
| `aflt doctor` | Read-only environment checks (includes notify status; never prints the key) |
| `aflt notify test` | Send a sample notify webhook event |
| `aflt loop` | Multi-phase eval/fix runner (`validate` / `run [--dry-run\|--fresh\|--force\|--allow-existing]` / `continue [--detach]` / `start` / `pause` / `status` / `stop` / `resume [--detach]` / `approve` / `budget` / `retry` / `model` / `reload`) |
| `aflt loop init` | Draft and validate project-local loop/prompts from SPEC/AGENTS and human guidance |
| `aflt loop reload` | Apply your edits to a loop's config (validated; between steps when the loop runs; never starts a runner) |
| `aflt models` | Model ids an engine offers (`--engine`, `--refresh`) |
| `aflt service` | macOS LaunchAgent for the dashboard (`install` / `uninstall` / `status`) |
| `aflt space` | Named spaces (`list` / `ls` / `create` / `current` / `remove` / `archive` / `restore` / `retire` / `rehome`; `archive <name> [--project P] [--dry-run]` — `--dry-run` only with `--project`; `restore <zip> [--as NAME] [--overwrite] [--no-engine] [--dry-run]` brings a zipped space back) |
| `aflt holdout` | Sealed holdout for improving loops (`init` / `seal` / `score` / `status <dir>`): encrypted answers, score-only output, report-only in loops ([holdout evaluation](../how-to/holdout-evaluation.md)) |
| `aflt eval measure` | Hermetic self-measurement → `eval/results/<timestamp>.json` |
| `aflt eval score` | Deterministic 0–100 score vs `eval/RUBRIC.md`; appends `eval/history.jsonl`; optional `--write-baseline` |
| `aflt eval report` | Latest score + trend from history (`--json`) |
| `aflt eval gate` | RUBRIC GUARD; `--improve` adds suite green + score ≥ baseline |
| `aflt eval plateau` | Improve-loop stop check (plateau / max rounds) |
| `aflt eval tile-dungeon` | Live paired candidate/base trials with recorded scores and artifacts (`--dry-run` previews) |
| `aflt guide` | List or print the guides shipped with this install (`--path`, `--url`, `--json`) |
| `aflt help` | This usage text |

Exit codes (global): `0` ok · `1` error · `2` wait timeout · `3` waiting · `75` critical registry write after run.

</details>

<details>
<summary>Full <code>af --help</code> usage sketch</summary>

See `af --help` / `aflt help` for the authoritative flag list. `aflt <command> --help` and `-h` are side-effect free (exit `0`; no session/files/engine spawn). Long-form help covers every command above including messaging MCP install paths, wait grace, docs force defaults, and the full `AGENTFLEET_*` environment block.

</details>
