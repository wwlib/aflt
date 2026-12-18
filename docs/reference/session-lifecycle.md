# Session lifecycle commands

[← README](../../README.md)

See also: [sessions & registry](sessions.md), [tutorial 03 — live dashboard](../tutorial/03-dashboard.md), [tutorial 05 — memory, timeline, turns, and docs](../tutorial/05-memory.md), [tutorial 08 — purge, archive, and orphans](../tutorial/08-purge.md).

## Session lifecycle commands

| Command | Purpose |
|---------|---------|
| `aflt new` | Create engine session → register → interactive launch |
| `aflt add` | Register an existing chat / Copilot UUID |
| `aflt ls` / `aflt sync` | List (optional `--project`); persist Herdr evidence |
| `aflt timeline` | Read-only project session tree (+ best-effort commits) |
| `aflt projects` | Read-only project↔repo mappings + checkout validation |
| `aflt dashboard` | Live activity UI (serves by default; loops view only) or SVG/HTML snapshot (`--snapshot`); not `aflt memory dashboard` |
| `aflt making-of` | Self-contained page for a loop run: every AI call, commit + diff, artifact, recorded cost (`--out`, `--serve`, `--build-url`, `--with-files`, `--json`); also `/making-of/<loop>` on the dashboard |
| `aflt turns backfill` | Import interactive turns into `runs/<id>/turns.jsonl` (dry-run unless `--apply`) |
| `aflt memory` | Opt-in project-memory git repo (`init` / `sync --commit --push` / `dashboard` / `config` / `doc` / `status` / `where`) |
| `aflt run` / `aflt log` | Headless create-or-resume; print last capture |
| `aflt resume` / `aflt pick` | Resume one, interactive pick, or `--all` |
| `aflt rename` / `aflt note` / `aflt done` | Metadata |
| `aflt cwd` / `aflt set-cwd` | Show or change folder (refreshes branch; live tab not moved) |
| `aflt archive` / `aflt unarchive` | **Deprecated** — registry soft-hide (`archived` + `archivedAt`); migrate with `space rehome --archived` then `space archive`; dashboard archive actions return 410 |
| `aflt rm` | Drop registry row(s) + af-owned results/plans under the space home (keeps `runs/<id>/`; exact id/title; TTY fuzzy pick; multi-arg) |
| `aflt purge` / `aflt rm --purge` | Full delete (registry + `runs/<id>/` + engine chat when certain); dry-run unless `--apply` |
| `aflt orphans` | Scan orphan/stale sessions & chats; selective `--purge --ids … [--apply]` |
| `aflt export` / `aflt import-file` | Backup / merge registry JSON |

**Dashboard space and execution:** plain `aflt dashboard` serves (`--serve` is
an accepted alias), and one process views every space. Pick one in the header
dropdown or open `?space=` (API calls without a space return `needsSpace` + the
space list — never a silent default). `--space` / project `space` only **preselect** the UI
(redirect `/` → `/?space=X`). The dashboard does not run loops: loops run on
their own background runner (`aflt loop start`), and the Loops buttons start a
detached `aflt loop resume` runner in the viewed space when none is running
(log `<space home>/logs/loop-<name>.log`). Nothing restarts a crashed runner on
its own; press `f` on the loop in `aflt --interactive`. `aflt service install`
still requires an explicit named space.

<details>
<summary><code>aflt new</code> / <code>aflt add</code> / <code>aflt resume</code> / <code>aflt run</code> options</summary>

- **`aflt new "<title>"`** — `--cwd` `--prompt` `--model` `--engine cursor|copilot|opencode` `--project` `--force` `--messaging|--no-messaging` `--tag` `--dry-run` (plus Cursor `--no-trust` where applicable)
- **`aflt add "<title>" --chat <id>`** — `--cwd` `--model` `--engine` `--project` `--tag` `--prompt`
- **`aflt run`** — `--prompt` (required) `--cwd` `--model` `--engine` `--project` `--mode ask|plan` (Cursor) `--force` `--output-format text|json` `--timeout` `--messaging|--no-messaging` `--no-docs` `--dry-run` `--json`
- **`aflt timeline [<project>]`** — `--all` `--json` `--since <date>` (ISO or YYYY-MM-DD); read-only. Default project: `<project>` arg → `AFLT_PROJECT` → cwd's derived project. Text shows local times (JSON keeps ISO UTC). Commits come from each session's own cwd (`commitsReason`: `not-git` / `missing-cwd`); an open-ended row that is not a live run is bounded at `lastUsed` (`open-ended` when it never ran).
- **`aflt dashboard`** — local live activity dashboard (a viewer: it never starts loops on its own; completion capture is separately opt-in). `aflt dashboard [--port 8787] [--host 127.0.0.1] [--json]` (`--serve` is an accepted alias) binds only the requested host (default `127.0.0.1:8787`) and serves a **history-first** UI with SSE updates; Ctrl-C to stop. Default view: collapsible project → session → sub-session tree with an **activity-only** Gantt timeline (completed/failed turn markers at completion time — no working/idle bars; hover a marker for redacted prompt/reply; markers appear only on the session that produced them — project rows never roll up child markers). Timeline scale is zoomable (buttons + ctrl/⌘-wheel or pinch), pannable (drag the axis/track), and has presets (24h / 7d / 30d / all); crowded markers stack or collapse into a count badge that expands on click so each turn stays selectable. Sort: recent activity, created, name, project; dormant projects collapsed. History and Graph share one state vocabulary and colors: **Working** (green), **Waiting** (orange), **Idle** (gray), **Completed** (blue), **Failed** (red) — filter chips, badges, Graph legend/rings/dots, detail panel, and stats all use the same labels. Rows show waiting `?` / working spinner; click opens the history panel; **no History row hover popups** (Graph node tooltips stay). Double-click a session focuses its live Herdr terminal (same loopback-only `/api/herdr/focus` as Graph — when the page is opened from another device, an inline note says Herdr open only works on the Mini). The star graph remains available via the Graph toggle: zoom (buttons + wheel/pinch), drag-to-pan, Fit-to-view, and a Spread slider for force-layout elasticity (defaults to a tighter fit-to-view layout; prefs in `localStorage`). History panel: “where we left off” + prompt/reply pairs from `~/.agentfleet/runs/<id>/`, status notes, Copilot completions. Sensitive values are redacted; write/action endpoints stay loopback-only even when serving on LAN (`--host 0.0.0.0`). Stats **Working** / **open** = agent actually working (Herdr OSC 7501 `status=working`, or live headless `runPid`) — not merely `herdr.runtime=running` (pane alive; Herdr Agents panel shows idle). Registry-`active` alone does not count. Project badges/rings/filters roll up from session live states only (`waiting > working > failed > idle > completed`; empty → idle). A loop's `loop-<name>` row lists all its phases in Loops-tab order: prompt phases as their sessions, command-only (`script`) phases as lighter **no agent** step rows / dashed-square Graph nodes with phase status and eval score (not counted as sessions in stats or project roll-ups; click selects the loop); runner rows from earlier starts of the same loop nest under the current one as **previous run (stopped)** (issue #48). Memory-only folders with no sessions sit in a collapsed **No sessions (N)** group at the bottom of History (still clickable for notes); they are omitted from the Graph and from Active project counts. **Hide dormant** (default on, `localStorage`) hides idle/completed projects whose last activity is older than the 24h Active window from Graph and History; working/waiting/failed stay visible, with a “N dormant hidden” count. **Show archived** (off by default, `localStorage`) reveals legacy soft-archived sessions if any remain in the registry; per-session Archive / Unarchive UI actions are removed (API returns 410). Remove / Delete still use loopback + action-token only (same Mini-only gate as Herdr focus). Timeline preset/view and Graph Spread also persist in `localStorage`. Legacy project name `af` groups under `aflt`. `aflt dashboard --snapshot <file.svg|html>` writes a standalone SVG or self-contained HTML snapshot (no server). Separate from **`aflt memory dashboard`**, which regenerates the memory repo's root `DASHBOARD.md`.
- **`aflt memory`** — opt-in project memory (local git repo). `init <path>` registers `memoryRepo` in config (or override with `AFLT_MEMORY_REPO`). `sync [<project>…]` writes `<repo>/<project>/_aflt/timeline.md` + `sessions.jsonl`, then regenerates root `DASHBOARD.md` (complete Active/Dormant table for all memory-repo + registry projects; default 14-day ET window via `--active-days` / config `memoryActiveDays`). `Sessions (open/idle/total)` uses the same open/idle rules as the live dashboard (Herdr-exited → idle). Legacy project `af` aliases to `aflt` for folder selection and rows (registry `project` left as `af`; existing `af/` human folders are not deleted). `aflt memory dashboard` regenerates `DASHBOARD.md` only. `aflt memory config` refreshes template-managed root files (`DOC-AGENT.md`, `DOCUMENTATION-PROCESS.md`) after an aflt upgrade (dry-run by default; `--apply` writes, keeping `*.bak` only when the existing file had local edits; then regenerates root `DASHBOARD.md` like dashboard, preserving the doc-bot summary block; optional `--commit`/`--push` mirror sync). Default sync target: cwd/`AFLT_PROJECT`; `--all` skips `adhoc` unless `--include-adhoc`. Redaction ON by default for generated files (home → `~`; private IPs, `*.local` hosts, emails, token-like strings, long hex/base64 → `[redacted]`; `--no-redact` to disable; doc-bot summary block in `DASHBOARD.md` is preserved verbatim and not redacted). Output is deterministic and only rewritten on change, so a repeat sync changes nothing. Human files (`<project>/README.md`, `dashboard.md`, `status-notes/`) are created only if missing and never overwritten or committed by aflt (never write `DASHBOARD.md` inside a project folder); to map a repo to a differently named memory folder, set `"project"` in its `.agentfleet.json`. Optional sync `--commit` stages root `DASHBOARD.md` + `*/_aflt/**` (refuses dirty index; no `--dry-run`); `--push` requires `--commit` and pushes to `@{u}` when a commit was made or the branch is ahead. Nightly: `aflt memory sync --all --commit --push`, then (optionally) `aflt memory doc` to fill the Doc Bot summary (separate commit, only when instructed). `aflt memory doc [--engine cursor|copilot]` launches an `aflt run` session titled `doc-bot` in the memory repo with `DOC-AGENT.md` as the prompt, so the same role works on a Cursor CLI machine or a Copilot CLI laptop. `status` / `where` are read-only. `aflt doctor` reports when `DOC-AGENT.md` is outdated.
- **`aflt resume <title|id>`** — `--via herdr|plain` `--here` `--open|--no-open` `--prompt` `--force` `--dry-run` `--no-herdr-app`
- **`aflt resume --all`** — `--tag` `--via tmux|iterm2|wezterm|herdr|plain` `--open|--no-open` `--force` `--dry-run` `--no-herdr-app`
- **`aflt archive` / `aflt unarchive`** — **deprecated** (stderr/JSON warning). Still sets/clears `archived` + `archivedAt` for migration only; prefer `aflt space archive` / restore. `--with-children` includes descendants. Refuses running/waiting unless `--force`. Run logs untouched.
- **`aflt rm`** — exact id/title preferred (multi-arg); TTY confirms/picks fuzzy matches (agents: exact only); `--keep-files` `--force` `--dry-run`; or `--children <master> [--with-master]`. Deletes only registry-backed results/plans inside the space home (and legacy fleet-root handoffs only when allowed and paths resolve under `~/…/results` or `plans`, not through a symlinked directory); never deletes `runs/<id>/` logs; clears `parent` on remaining children. `aflt rm --purge` is a synonym for `aflt purge`.
- **`aflt purge <title|id>…`** — full delete: registry row, `runs/<id>/`, results/plans, master message log, and the engine Copilot/Cursor chat directory when the path mapping is unique/certain. **Dry-run by default**; pass `--apply` to mutate. Never touches Herdr panes. Refuses busy sessions unless `--force` (prefer `aflt stop` first). `--yes` skips typed confirm (required for non-TTY apply). `--aflt-only` / `--no-engine` skips engine files; `--engine-only` skips af files; `--no-transcripts` skips Cursor `agent-transcripts/`.
- **`aflt orphans`** — scan-only by default (`--days N`, `--engine cursor|copilot|all`, `--category`, `--json`, `--allow-uncertain-engine`, `--include-interactive`). Categories include `orphan-runs`, `missing-cwd`, `archived-old`, `stale-empty`, best-effort `orphan-engine-chat`, and report-only `herdr-orphan-pane`. Selective purge: `aflt orphans --purge --ids <id,…> [--apply] [--yes] [--force]` (never auto-kills Herdr panes; never purges all orphans without selection).

</details>

### Project status and docs in the live dashboard

When a memory repo is configured, **Project status & docs** lets you select a
project (or click a history-tree / graph row) to see Doc Bot's recorded progress
and blockers from the root `DASHBOARD.md` summary table. The history panel also
surfaces the latest status note under “where we left off.” Open the project's
`README.md`, `dashboard.md`, or ten latest dated `status-notes/*.md` in the
read-only rendered Markdown reader, with a **View source** toggle. Headings,
lists, tables, links, and fenced code blocks render locally using bundled
[Marked](https://marked.js.org/) (MIT); no CDN or npm runtime dependency is
required. Raw HTML is escaped and images are shown as text without loading
external content. Relative links open only documents already included in the
preview; web links open separately. Archived notes are excluded. Documents refresh with
live state updates; no sync or Doc Bot run is triggered. Previews redact
sensitive values, are limited to 32 KiB each, and never follow filesystem links outside
the memory repo. Missing summaries and read errors are shown explicitly.
HTML snapshots include the offline reader and embedded documents; SVG
snapshots include Doc Bot summaries in project tooltips.
The HTML dashboard supports light/dark system themes (`?scoutTheme=light` or
`?scoutTheme=dark` to override).
Solid graph links show the session hierarchy: projects connect to root sessions,
and parents connect directly to their workers, without duplicate project links.
Sessions whose parent is absent connect to their project instead.
Long session-node labels use the first nine and last six ID characters
(for example, `pla-funne...29c501`); popups retain the full ID. Their popups show only the activity
state, session ID, engine, saved lifecycle status, and Herdr runtime status;
project popups show only the Doc Bot summary. Popups remain visible briefly
after leaving a node so you can move into them to select and copy text. They stay
steady while hovered, then dismiss after rollout. Click empty graph space or
press Escape to dismiss any popup immediately.
Double-click any agent node (any color) in the live local dashboard to select its
existing terminal in Herdr and raise the app. Single-click still shows details.
Herdr must already be open, with one live terminal labeled for that session;
unavailable or ambiguous terminals produce a visible sidebar error. This never
resumes, launches, or sends input to an agent. Offline snapshots cannot focus Herdr.
Canonical live states (History + Graph): Working (green spinning ring), Waiting
(orange dashed ring + `?`), Idle (gray), Completed (blue), Failed (red). Graph
tooltips and detail badges use the same labels; History row hover popups are
disabled (timeline marker popups show prompt/reply instead). Herdr's explicit
turn-complete signal means Completed, not Waiting; completion remains visible
through idle until new work or a new prompt. Live headless workers also show
Working/Completed states. Detection uses confirmed runtime signals and aflt's
worker state, not ordinary inactivity; engines without those signals cannot
reliably expose input prompts. Spinners respect reduced-motion preferences.
Existing open/session counts and lifecycle status are unchanged.

The latest native Copilot **Task Complete** message is rendered as Markdown in
session/project details. Earlier completions
remain historical messages when new work starts; they do not mark the new work
complete. HTML snapshots include these messages without writing notes.

To automatically save completion messages for the Doc Bot while the live
dashboard runs:

```bash
aflt dashboard --capture-completions
```

This opt-in mode requires a configured memory repo. It backfills successful
`session.task_complete` events from registered Copilot sessions, then captures
new events on the live refresh. Each message becomes a redacted
`<project>/status-notes/YYYY-MM-DDTHHMMSS-task-complete-<id>.md` note.
Generated receipts under `<project>/_aflt/task-completions/` prevent duplicates
across restarts and preserve decisions to archive older notes. Human files are
never overwritten; capture errors appear in the dashboard. The Doc Bot reads
these notes on its next pass; capture does not launch it, commit, push, or
change session lifecycle. Other engines, or turns without a native Task Complete
event, do not get an invented completion message. Without this flag the
completion capture does not write memory notes (local
`runs/<id>/turns.jsonl` may still be appended for History Gantt — see below).
Loop runners have a separate memory-note path.

### Interactive turn capture (History Gantt)

Interactive Copilot turns (and Cursor transcripts when uniquely mapped) are
captured into `<space folder>/runs/<id>/turns.jsonl` so the dashboard History
Gantt shows completed markers with redacted prompt + reply text on hover. Live
dashboard refresh pairs each Copilot `user.message` with the final
`assistant.message` of the agent loop that follows (completed when the next
*new* turn's `user.message` arrives, or on a trailing `assistant.turn_end`
whose last assistant message has no pending `toolRequests`). Mid-turn steering
`user.message` events join onto the open loop's prompt. Successful
`session.task_complete` events merge into the same turn when present (assistant
text wins; the summary is kept as `taskCompleteSummary`) and always pair with
the most recent preceding `user.message` so History hover is not `(no prompt)`.
Re-running backfill patches existing `turns.jsonl` rows that lack a prompt
(idempotent; no duplicates) and refreshes `usage-summary.json` from engine
stores when token metrics are available (or chars/4 estimates otherwise).
Incremental sync persists offsets / in-progress loop state so partial loops
are not recorded early. This is separate from `--capture-completions` memory
notes.

```bash
# Preview what would be imported (default = dry-run)
aflt turns backfill --json
aflt turns backfill my-session --engine copilot

# Write turns.jsonl (idempotent; safe to re-run)
aflt turns backfill --apply
aflt turns backfill my-session --engine copilot --apply --json
```

Secrets are redacted before disk write. `emitTurnCaptured` enqueues redacted
turns in `doc-bot-pending.json` for batched Doc Bot notification. Pending
items flush as one message **after a dated note is written**; messaging requires
both sides to opt in and never wakes agents. Acknowledge handled batches with
`aflt docs notify ack`. An optional in-process handler may still be registered
via `setTurnCapturedHandler`.
