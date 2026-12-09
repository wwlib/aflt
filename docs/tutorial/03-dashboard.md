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

Named spaces get a unique dashboard port (8788+ by default, or pass `--port`) in their `config.json` when created, skipping reserved ports **8787** and **8792**, ports another space records, and ports already in use (`dashboard --serve` notes its port in `dashboard-serve.json` with `multiSpace: true`). **`aflt dashboard --serve`** starts with **no space bound** — pick one in the Space dropdown or open `?space=NAME`. `--space` / project `.agentfleet.json` `space` only **preselect** (redirect to `/?space=X`). The dashboard only shows loops; it never starts them on its own (loops run in the background after `aflt loop start`). Open the URL printed by the server.

```bash
aflt --space tutorial dashboard --serve --port 8790 --host 127.0.0.1
```

Binding beyond loopback (LAN) is possible with `--host`, but write/action endpoints stay loopback-only with an action token. Prefer `127.0.0.1` while learning.

`--capture-completions` opts into writing Copilot Task Complete events as memory status notes. Activity collection does not change session lifecycle or Herdr, but may append local turns under `runs/<id>/turns.jsonl`.

Serving does not run loops. Pressing **Start**, **Resume**, **Approve** or **Retry** on the Loops tab starts that loop's background runner if nothing is running it (the same thing `aflt loop start` does). If a runner crashes, nothing restarts it on its own: press `f` on the loop in `aflt --interactive`, or run `aflt loop resume <name> --detach`. The old `--run-loops` flag, which made the dashboard start and restart loops itself, is deprecated and goes away in the next release.

Blocks until SIGINT/SIGTERM.

## Space switcher (read other fleets from one server)

The dashboard you start is the **serving** space: its SSE refresh always
targets that home. Mutation APIs (archive, loop start/approve,
Herdr focus) apply to whichever space you are **viewing** — the header **Space**
dropdown or `?space=<name>` on the URL.

The dropdown lists **named spaces only** under `~/.agentfleet/spaces/` (no
`(default)` row for the fleet-root home). The dashboard starts with no space
bound. With no `?space=`, a space preselected by `--space NAME` (or the
project's `.agentfleet.json` `space`) opens first, else a still-valid saved
pick; otherwise the dropdown asks you to choose (`/api/state` returns
`needsSpace`) — it never picks the first named space for you. Once a space is
chosen the UI puts `?space=` in the URL. If there
are no named spaces yet, it shows an empty state (`aflt space create <name>`)
instead of the fleet root. The choice is stored in `localStorage` and mirrored
in the URL (`?space=` wins on reload). When you view a space this process is not
serving, the meta line notes that writes land in that space.

You do not need a second `dashboard --serve` on another port just to inspect or
mutate another space from one tab. Loops in any space keep running whether or
not a dashboard is open.

`GET /api/spaces` lists each named space with its **live** bind when a dashboard
is up (`port`, `pid`, `dashboardUrl`, `dashboardLive: true`) and keeps the
config.json port as `configuredPort`. A serve on an ephemeral port (even in the
8800–8820 band reserved for game verify) still reports live.

## History, Graph, Gantt, Loops

**History** is the default tab: a collapsible project/session tree plus an **activity-only** Gantt (completed/failed turn markers). Turn markers show when a run finished — not live “working” spans. Headless loop phases appear once (Cursor transcript twins are dropped); prompt teasers strip Cursor wrappers and the plan-mode/pkill preamble. Status-note markers use the real time from the filename (America/New_York), not noon UTC. **Graph** is the optional star view (zoom/pan, Fit, Spread) with the same state colors.

**Loops** is a separate tab: it lists `aflt loop` definitions and runners **in the fleet home you are viewing** (pause/resume, eval tails). Loop phase sessions also appear under their project in **History** once a phase has run.

History and Graph show **every phase of a loop**, in the same order as the Loops tab, under the loop's `loop-<name>` row (issue #48). Phases with a prompt are the agent sessions they started, unchanged. Command-only phases (`type: "script"`: no prompt, so no agent session) are lighter **step** rows with a **no agent** badge, the phase status (`passed`, `failed`, `pending`, …) and the eval score when there is one; in Graph they are small dashed squares labeled `<phase> · <score>` / `no agent`. Their status and score come from the same loop state as the Loops tab. Clicking a step selects its loop. When a loop was started more than once (for example `aflt loop run --fresh`), the earlier `loop-<name>` runner rows are folded under the current one, marked **previous run (stopped)** and shown as Completed, with their own phase sessions still nested under them; nothing is deleted. These rows are also drawn in the `--snapshot` SVG/HTML. To inspect or change another space without a second server, use the header **Space** dropdown or `?space=<name>`; writes target the viewed space’s fleet home, and starting, resuming, approving or retrying a loop there starts its background runner in that space. Extra ports (8788+ recorded per space) are optional — pick a free port (`aflt space list --json`); never reuse a port another app already binds.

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
