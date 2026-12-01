# 03 — Live dashboard

**Goals**

- Start `aflt dashboard --serve` on the right host/port for your space
- Know History vs Graph vs Loops, and the Gantt timeline
- Distinguish the live UI from `aflt memory dashboard`
- Optionally install the macOS LaunchAgent via `aflt service`

Screenshots: [dashboard-graph.png](../images/dashboard-graph.png), [dashboard-history.png](../images/dashboard-history.png), [dashboard-sessions.png](../images/dashboard-sessions.png), [dashboard-loops.png](../images/dashboard-loops.png) (Loops view), [dashboard-loops-copilot.png](../images/dashboard-loops-copilot.png) (Loops view with Copilot credits), [dashboard-history-loop.png](../images/dashboard-history-loop.png) (a loop's phase sessions in History).

## Serve

```bash
unset AGENTFLEET_HOME
aflt --space tutorial dashboard --serve
# defaults: --host 127.0.0.1 --port 8787 (or the space's recorded port)
```

Named spaces get a unique dashboard port (8788+) in their `config.json` when created, skipping ports another space records and ports already in use (for example a dashboard started with `--port`; `dashboard --serve` notes its port in `dashboard-serve.json`). Default / no-space behavior stays **8787** and LaunchAgent label `dev.aflt.dashboard`.

Serving does **not** read the project's `.agentfleet.json` space automatically. Pass `--space <name>` or set `AFLT_SPACE`, even when you are inside that project's folder. Open the URL printed by the server; port 8787 may still show a separate default fleet.

```bash
aflt --space tutorial dashboard --serve --port 8790 --host 127.0.0.1
```

Binding beyond loopback (LAN) is possible with `--host`, but write/action endpoints stay loopback-only with an action token. Prefer `127.0.0.1` while learning.

`--capture-completions` opts into writing Copilot Task Complete events as memory status notes. Activity collection does not change session lifecycle or Herdr, but may append local turns under `runs/<id>/turns.jsonl`.

The server also starts a **loop scheduler**: registered active loops in the selected fleet can launch workers, update state, and write configured loop memory notes. Serving is therefore not always passive. A snapshot starts no scheduler.

Blocks until SIGINT/SIGTERM.

## Space switcher (read other fleets from one server)

The dashboard you start is the **serving** space: its loop scheduler, SSE
refresh, and mutation APIs (archive, loop start/approve, Herdr focus) always
target that home only.

The header **Space** dropdown lists the default fleet home `(default)` and every
named space under `~/.agentfleet/spaces/`. Pick one to load that space's
History, Graph, Loops, and **Making of** views read-only. The choice is stored in
`localStorage` and mirrored in the URL as `?space=<name>` so you can bookmark or
share it (`?space=` wins on reload). The meta line shows **view-only** when you
are not on the serving space; actions return a clear error and, when known, a link
to that space's own dashboard URL (from `config.json` or `dashboard-serve.json`).

You do not need a second `dashboard --serve` on another port just to inspect
another space. You still run `aflt --space tutorial dashboard --serve` (or a
LaunchAgent per space) when you want **writes** and unattended loop scheduling
against that space.

## History, Graph, Gantt, Loops

**History** is the default tab: a collapsible project/session tree plus an **activity-only** Gantt (completed/failed turn markers). Turn markers show when a run finished — not live “working” spans. **Graph** is the optional star view (zoom/pan, Fit, Spread) with the same state colors.

**Loops** is a separate tab: it lists `aflt loop` definitions and runners **in the fleet home you are viewing** (scheduler, pause/resume, eval tails). Loop phase sessions also appear under their project in **History** once a phase has run. To inspect another space without a second server, use the header **Space** dropdown or `?space=<name>` (read-only); keep one `dashboard --serve` on port **8787** for mutations on the space that process was started with. Only start extra ports (8788+ recorded per space) when you need unattended scheduling in that space — pick a free port (`aflt space list --json`); never reuse a port another app already binds.

Shared state vocabulary: **Working** (green), **Waiting** (orange), **Idle** (gray), **Completed** (blue), **Failed** (red). Timeline presets: 24h / 7d / 30d / all; zoom and pan supported.

Each loop row has **Making of** (`/making-of/<loop>`). See [09 — Loops](09-loops.md).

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

- Default label/plist: `dev.aflt.dashboard`
- Named space: `dev.aflt.dashboard.<space>` (never overwrites the default)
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

Do **not** start a long-lived dashboard against your real default home while following this tutorial. If you serve, use `--space tutorial` and stop with Ctrl-C.
