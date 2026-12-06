# 03 — Live dashboard

**Goals**

- Start `aflt dashboard` and switch between spaces in the UI
- Know History vs Graph vs Loops, and the Gantt timeline
- Distinguish the live UI from `aflt memory dashboard`
- Optionally install the macOS LaunchAgent via `aflt service`

Screenshots: [dashboard-graph.png](../images/dashboard-graph.png), [dashboard-history.png](../images/dashboard-history.png), [dashboard-sessions.png](../images/dashboard-sessions.png), [dashboard-loops.png](../images/dashboard-loops.png) (Loops view), [dashboard-loops-copilot.png](../images/dashboard-loops-copilot.png) (Loops view with Copilot credits), [dashboard-history-loop.png](../images/dashboard-history-loop.png) (a loop's phase sessions in History).

## Serve

```bash
unset AGENTFLEET_HOME
aflt dashboard
# defaults: --host 127.0.0.1 --port 8787; --serve is an optional alias
```

Plain `aflt dashboard` serves; you do not choose a space first. One dashboard shows every named space — switch with the Space dropdown or `?space=NAME`. Spaces do not need their own dashboard port: new spaces record none, and the server uses `--port` or 8787 (a legacy `dashboard.port` in a preselected space's `config.json` is still honored). The running server notes its port in `dashboard-serve.json` with `multiSpace: true`. `--space` / `AFLT_SPACE` / project `.agentfleet.json` `space` only **preselect** the view (redirect to `/?space=X`). One process schedules loops for every named space it can lease (skips spaces a live legacy per-space dashboard already owns). For safe inspection: `aflt dashboard --scheduler-dry-run` (or `AFLT_SCHEDULER_DRY_RUN=1`) attaches leases and reports what it would resume without starting loops. Open the URL printed by the server.

```bash
aflt dashboard --port 8790 --host 127.0.0.1   # only when 8787 is taken
```

Binding beyond loopback (LAN) is possible with `--host`, but write/action endpoints stay loopback-only with an action token. Prefer `127.0.0.1` while learning.

`--capture-completions` opts into writing Copilot Task Complete events as memory status notes. Activity collection does not change session lifecycle or Herdr, but may append local turns under `runs/<id>/turns.jsonl`.

The server also starts a **loop scheduler**: registered active loops in the selected fleet can launch workers, update state, and write configured loop memory notes. Serving is therefore not always passive. A snapshot starts no scheduler.

Blocks until SIGINT/SIGTERM.

## Space switcher (read other fleets from one server)

The dashboard is not bound to one space. Mutation APIs (archive, loop start/approve,
Herdr focus) apply to whichever space you are **viewing** — the header **Space**
dropdown or `?space=<name>` on the URL.

The dropdown lists **named spaces only** under `~/.agentfleet/spaces/` (no
`(default)` row for the fleet-root home). With no `?space=`, a dashboard started
with `--space NAME` opens that space; otherwise a still-valid saved pick
wins, else the first named space — and the UI puts `?space=` in the URL. If there
are no named spaces yet, it shows an empty state (`aflt space create <name>`)
instead of the fleet root. The choice is stored in `localStorage` and mirrored
in the URL (`?space=` wins on reload). When you view a space this process is not
serving, the meta line notes that writes land there but the loop scheduler is not
running for that space; the UI shows a short notice after cross-space loop actions.

You do not need a second `aflt dashboard` on another port to inspect,
mutate, or schedule another space: one process leases and schedules active
loops for every named space it can own.

`GET /api/spaces` lists each named space with its **live** bind when a dashboard
is up (`port`, `pid`, `dashboardUrl`, `dashboardLive: true`) and reports a legacy
config.json `dashboard.port` as `configuredPort` (`null` when the space records
none, which is the default for new spaces). A serve on an ephemeral port (even in the
8800–8820 band reserved for game verify) still reports live.

## History, Graph, Gantt, Loops

**History** is the default tab: a collapsible project/session tree plus an **activity-only** Gantt (completed/failed turn markers). Turn markers show when a run finished — not live “working” spans. Headless loop phases appear once (Cursor transcript twins are dropped); prompt teasers strip Cursor wrappers and the plan-mode/pkill preamble. Status-note markers use the real time from the filename (America/New_York), not noon UTC. **Graph** is the optional star view (zoom/pan, Fit, Spread) with the same state colors.

**Loops** is a separate tab: it lists `aflt loop` definitions and runners **in the fleet home you are viewing** (scheduler, pause/resume, eval tails). Loop phase sessions also appear under their project in **History** once a phase has run. To inspect or change another space without a second server, use the header **Space** dropdown or `?space=<name>`; writes target the viewed space’s fleet home, and starting, resuming or approving a loop there makes this server schedule that space’s loops too. A second dashboard on another port is never required; if you start one, pick a free `--port` and never reuse a port another app already binds.

Shared state vocabulary: **Working** (green), **Waiting** (orange), **Idle** (gray), **Completed** (blue), **Failed** (red). Timeline presets: 24h / 7d / 30d / all; zoom and pan supported.

Each loop row has **Making of** (`/making-of/<loop>`). See [09 — Loops](09-loops.md).

### When a loop fails (Loops tab)

The detail panel shows a diagnosis banner with recovery buttons. Every button
names the matching CLI (tooltip). Actions that change budget or force-resume ask
for confirmation. Works for whichever space is selected (`?space=` / Space
dropdown).

| Case | Banner | Dashboard | CLI |
|---|---|---|---|
| Budget exceeded | used/limit | Raise limit / Remove limit → Resume | `aflt --space <s> loop budget <name> --max-runs N\|unlimited --resume` |
| Dead runner | Runner stopped unexpectedly | Resume (force) | `aflt --space <s> loop resume <name> --force` |
| Approval gate | Waiting for approval (+ notify-off warning when the space has no `notify.url`) | Approve | `aflt --space <s> loop approve <name>` |
| Phase failed | last error / eval tail | Retry phase / Resume / Making of | `aflt --space <s> loop retry <name> [--phase id]` |

![Loops view of a completed hello-aflt run](../images/dashboard-loops.png)

Times are shown in your browser's local time zone with a short zone label (for example `2026-11-24 14:51:06 EST`): the **Recent** list, session and project details, timeline tooltips, the Loops detail (**Started** / **Updated**) and the making-of page. JSON APIs keep ISO UTC. The static `--snapshot` SVG stamp is rendered on the server and stays in ET.

This is **not** `aflt memory dashboard`, which only regenerates the memory-repo root `DASHBOARD.md`.

## Snapshot

```bash
aflt --space tutorial dashboard --snapshot /tmp/aflt-tutorial.html
# or .svg — parent dirs created as needed
```

Standalone SVG or self-contained HTML; no server. Snapshots cannot focus Herdr. Do not combine `--capture-completions` with `--snapshot`.

## macOS service (LaunchAgent)

```bash
aflt --space tutorial service status --json
aflt --space tutorial service install --print   # show plist without writing
# aflt --space tutorial service install         # writes LaunchAgent (mutates)
# aflt --space tutorial service uninstall
```

- Requires a named space (`aflt --space <name> service install …`); refuses the fleet root
- LaunchAgent label/plist: `dev.aflt.dashboard.<space>`
- Logs under `$AGENTFLEET_HOME/logs`
- KeepAlive runs `aflt dashboard --serve`
- Unsupported on non-macOS (clear error, exit 1)
- Default `--port` comes from the space config when set

Status text shape:

```text
label: dev.aflt.dashboard.tutorial
path: …/Library/LaunchAgents/dev.aflt.dashboard.tutorial.plist
exists: false
loaded: false
```

## Try it

Inspect the service plan for the tutorial space without installing, and confirm the space port:

```bash
aflt space create tutorial   # if needed
aflt --space tutorial service install --print --json | head -c 500
aflt --space tutorial space list --json
```

Do **not** start a long-lived dashboard without an explicit tutorial space while following this guide. If you serve, use `--space tutorial` and stop with Ctrl-C.
