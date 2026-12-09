# Making of aflt

This is the history of the **aflt** project itself — how AgentFleet grew from a session registry into a fleet orchestrator with loops, spaces, and a terminal UI. It is not the loop review page (`aflt making-of` / dashboard **Making of**); that feature appears here only as a product beat. Sources: git history, merged PRs, CHANGELOG, and README. Current main ends at the merge of [PR #38](https://github.com/wwlib/aflt/pull/38) (`11b5bb0`, 2026-12-06 23:09 -0500), right after [PR #36](https://github.com/wwlib/aflt/pull/36) (`0816cfa`, 22:46:57 -0500).

| Date | Beat | Pointer |
|------|------|---------|
| 2026-11-11 | Inception as agentfleet (`af`) 1.2.0; Herdr on day one | `c5e1f3c`, `8e1feef`…`f50797d` |
| 2026-11-12–13 | Copilot, master/worker orchestration, reboot recovery | `68877b5`, `b98a045`, `94db00a` |
| 2026-11-14 | Primary command becomes **aflt**; messaging + documentarian | `b0c849c`, `3ba382a`, `913c7d4`, `8a87ce0` |
| 2026-11-15–20 | Memory repo, live dashboard, OpenCode, notify, agent docs | `01c4453`, `828b287`, v1.4.0 |
| 2026-11-21 | Loops M1–M4 as v1.5.0; then eval E1–E3, named spaces, token usage | v1.5.0 (morning); PR #7 and later same-day merges |
| 2026-11-22–28 | hello-aflt, `aflt making-of` page, self-improve, eval contract | PRs #8–#16 |
| 2026-11-30 – 12-02 | Required named spaces; docs sync; session Making of scoping | PRs #17–#26 |
| 2026-12-02–03 | Wake/held messaging, allowAll, dispatch, tasks, `loop continue` | PRs #27–#31 → v1.6.0–1.10.0 |
| 2026-12-04 | `aflt --interactive` TUI and recipe wizard | PR #33 → v1.11.0 |
| 2026-12-05 | Wizard Do-not-disturb / `quick-example`; no-default-space dashboard; loop diagnose | PR #34 → `76436d9` |
| 2026-12-05–06 | aflti redesign: start-flow questions, Ink live view, aflt runs its own loop runners, dashboard viewer only, `AFLT_SPACE` removed | PR #36 → `0816cfa` |

```mermaid
timeline
    title Making of aflt
    11 Nov 2026 : Inception as agentfleet (af) 1.2.0 : Herdr on day one
    12-14 Nov 2026 : Copilot and master/worker orchestration : Rename to aflt
    15-20 Nov 2026 : Memory repo and live dashboard : OpenCode and v1.4.0
    21-28 Nov 2026 : Loops, eval, named spaces : hello-aflt and making-of pages
    30 Nov - 2 Dec 2026 : Required named spaces : Session Making of scoping
    2-3 Dec 2026 : Wake/held messaging, allowAll : loop continue
    4 Dec 2026 : aflt --interactive TUI and recipe wizard
    5 Dec 2026 : Wizard Do-not-disturb and quick-example : No-default-space dashboard and loop diagnose
    5-6 Dec 2026 : aflti redesign : Dashboard becomes a viewer, AFLT_SPACE removed
```

## Inception — 11 November 2026

The first commit on this repo (`c5e1f3c`, 2026-11-11 12:06 -0500) lands **agentfleet** (`af`) as version **1.2.0**: a Node CLI that tracks Cursor CLI chats in a local registry under `~/.agentfleet`, resumes them after reboot, and runs headless prompts so a controller can collect output without babysitting a TUI. The initial README names that controller role explicitly — “Grok Bot, scripts” — and SETUP still titles the headless section “controller / Grok Bot.” Motivation in-tree is the ephemeral nature of engine chat IDs and terminals; the later README “Why aflt” / “Why AgentFleet” sections restate the same thread (lost sessions, fleet visibility, delegation, long unattended builds, cost, memory, isolation, engine neutrality).

Andrew’s own reason for starting the project — not recorded in the early commits — was practical: his Grok Bot tokens kept running out while his Cursor tokens were plentiful. He built aflt to offload the work Grok Bot would do to coding CLIs (cursor-agent, GitHub Copilot CLI, or OpenCode), so the fleet could keep moving when Grok Bot was unavailable. In that case the human is the top-level decider and orchestrator. When Grok Bot is available, aflt can call a Grok Bot hook as a status notification.

A later goal was reproducing the hello-aflt loop on his work Mac with Copilot CLI and no Grok Bot, which is why engine-independent loops and token reporting mattered.

Herdr arrives the same afternoon and evening: resume fixes, default-to-Herdr attach, space/tab labels, `af adopt`, and the **af sessions** panel (`8e1feef` through `f50797d`). The registry and Herdr status columns (`STATUS` vs `HERDR`) are core from the start.

## Fleet orchestration and the aflt name — 12–14 November 2026

12 November adds Copilot interactive sessions, default-engine selection, and master → worker orchestration (`af master`, spawn/wait/result, orchestrator template; `68877b5`, `b98a045`), plus Copilot import and a hardening pass for dry-run/JSON/freshness. 13 November covers reboot recovery, `af cwd`, and per-session Herdr spaces (`94db00a`).

14 November is the rename day: `b0c849c` makes **aflt** the primary command (`af` / `agentfleet` aliases, `--version`); `3ba382a` rebrands logos, assets, docs, and repo URLs. The same day ships opt-in task messaging (`af msg` / inbox / thread / MCP) and the opt-in documentarian worker (`8a87ce0`), then `AGENTS.md` for agent-facing usage (`19862a9`).

## Memory, dashboard, and the 1.4.0 stack — 15–20 November 2026

15 November introduces the opt-in **aflt-memory** workflow (`aflt memory` init/sync/status, generated `DASHBOARD.md`, portable Doc Bot) and the live local activity dashboard (`aflt dashboard --serve` / `--snapshot`; `828b287`). Through 18–20 November the dashboard gains project insights, history-first tree + Gantt, archive/delete, and zoom/pan; opt-in direct messaging, project↔repo metadata, turn capture, purge/orphans, notify webhooks, agent-docs checkpoints, and the **OpenCode** engine land together as **v1.4.0** (2026-11-20).

The shots below are from the completed retro-rpg loop in space `retro-rpg` (4 December 2026), captured from the live dashboard on 5 December 2026.

![aflt dashboard History view of the completed retro-rpg loop and its phase sessions](images/making-of/retro-rpg-history.png)
*History view (7-day preset, Hide dormant off): the `retro-rpg` project, its loop container, and every phase session from m0 through plan-next.*

![aflt dashboard Graph view of the retro-rpg loop as a star of completed phase sessions](images/making-of/retro-rpg-graph.png)
*Graph view of the same run: the `retro-rpg` project in the center, with the loop master and phase sessions around it.*

## Loops, eval, and named spaces — 21–28 November 2026

21 November is the product hinge. That morning the repo merges loop milestones **M1–M4** (multi-phase plan → develop → evaluate → revise runner; dashboard scheduler and Loops UI; approval gates; `plan-next`) and tags them **v1.5.0**. The same afternoon adds eval milestones **E1–E3** (measure / score / gate / self-improve example), first-class **named spaces**, token usage tracking ([PR #7](https://github.com/wwlib/aflt/pull/7)), and a tutorial under `docs/tutorial/` — all after the 1.5.0 tag.

The next week hardens that stack in the open: Copilot live-run fixes ([PR #8](https://github.com/wwlib/aflt/pull/8)), the self-improving loop plus **`aflt making-of`** — the per-loop HTML review of every AI call, commit, and recorded cost ([PR #9](https://github.com/wwlib/aflt/pull/9), 2026-11-25) — then **hello-aflt** as the from-scratch tile-dungeon example ([PR #10](https://github.com/wwlib/aflt/pull/10)), loose ends, eval contract / guidance, and tier coverage ([PRs #11](https://github.com/wwlib/aflt/pull/11)–[#13](https://github.com/wwlib/aflt/pull/13)), docs-only loop policy and live-eval-before-gate ordering ([PRs #14](https://github.com/wwlib/aflt/pull/14)–[#16](https://github.com/wwlib/aflt/pull/16)).

![Making-of page for the completed retro-rpg loop, with summary tiles, a colored phase timeline, and the per-phase table](images/making-of/retro-rpg-loop-making-of.png)
*Loop Making of for `retro-rpg` (4 December 2026): 296 AI calls, 581 tool calls, 80.1 minutes of wall time, every phase passed.*

## Required spaces — 30 November – 2 December 2026

Spaces stop being optional. [PR #17](https://github.com/wwlib/aflt/pull/17) tracks script-phase AI workers in the making-of page and adds README “Why aflt.” [PR #18](https://github.com/wwlib/aflt/pull/18) adds a dashboard space switcher. [PRs #20](https://github.com/wwlib/aflt/pull/20)–[#25](https://github.com/wwlib/aflt/pull/25) (merged 30 November–1 December) form the isolation break: `aflt space rehome`, viewed-space writes, **always use named spaces** (creators refuse the fleet root), removal of `--no-space`, `space archive` / `retire`, and Herdr/CLI with no default space row. [PR #26](https://github.com/wwlib/aflt/pull/26) (2026-12-02) syncs README/tutorial/examples with that policy and scopes session Making of commits to the session (`baseSha` / activity window). Release **1.6.0** records the messaging delivery fields that follow.

![Making-of page for a single retro-rpg phase session, with summary tiles and a collapsed list of AI calls](images/making-of/retro-rpg-session-making-of.png)
*Session Making of for `loop-retro-rpg-m7` (one phase, not the whole loop): 65 calls, 17.2 minutes, scoped to this session only.*

## Coordination and continue — 2–3 December 2026

[PR #27](https://github.com/wwlib/aflt/pull/27) adds message `delivery` **held** vs **wake**, `agentRole`, and named channels. [PR #28](https://github.com/wwlib/aflt/pull/28) (v1.7.0) adds persistent **`allowAll`** / `--yolo`, chatless loop containers (`kind: "loop"`), `aflt guide`, clearer approval-gate UX, and cross-space loop scheduling from the dashboard. [PR #29](https://github.com/wwlib/aflt/pull/29) (v1.8.0) implements `aflt msg dispatch` to resume unread wakes. [PR #31](https://github.com/wwlib/aflt/pull/31) (v1.9.0) adds a shared task list, loop coordination on `blocked`, and an opt-in memory mirror of messages/tasks. [PR #30](https://github.com/wwlib/aflt/pull/30) (v1.10.0) ships **`aflt loop continue`**, per-phase acceptance, and stress-test correctness for onPass / History / Loops.

## Interactive TUI — 4 December 2026

[PR #33](https://github.com/wwlib/aflt/pull/33) (merged 2026-12-04 23:30 ET, `ddcb1f7`) releases **v1.11.0**: optional `aflt --interactive` (neo-blessed TUI for fleet, loops, alerts, and headless actions) and `aflt wizard` data-driven recipes (built-in `retro-rpg-example`), plus loop idle/stall timeout defaults and making-of `?space=` link hygiene. On this mainline the interactive surface is the `aflt --interactive` flag and wizard subcommand — there is no separate `aflti` binary in `package.json`.

## Wizard defaults and no-default-space dashboard — 5 December 2026

[PR #34](https://github.com/wwlib/aflt/pull/34) (merged 2026-12-05 13:26 ET / 18:26:49Z, `76436d9`) hardens the wizard and the multi-space dashboard together: **Do not disturb** (`plannedPhaseGate none`, unlimited budgets, `--no-gate`) plus a short built-in **`quick-example`** recipe beside `retro-rpg-example`; `aflt dashboard --serve` starts with **no space bound** (picker / `needsSpace`); cross-space `scheduler.lease` with `--scheduler-dry-run` and dead-runner recovery (the scheduler was short-lived: [PR #36](https://github.com/wwlib/aflt/pull/36) made the dashboard a viewer and deprecated `--run-loops`); shared **loop failure diagnosis** (`aflt loop status` / budget / retry); and optional per-phase **`title`** labels (`id · title`).

## The aflti redesign — 6 December 2026

[PR #36](https://github.com/wwlib/aflt/pull/36) (`feat/aflti-redesign`, merged 2026-12-06 22:46:57 ET / 03:46:57Z on the 7th, merge commit `0816cfa`) lands the approved [aflti redesign spec](design/aflti-redesign.md) (written 23:41 ET on 5 December) as 15 commits in about 23 hours: 166 files, +20,487 / −8,168 lines. The aim was to keep every feature but replace the flow: starting a loop becomes a short question conversation in the normal terminal, and watching and steering becomes one live screen. The work went in roughly this order:

- **Status truth, runners, models.** A loop that is not running now says so, with the fix; `aflt loop start` launches its own detached background runner (`ensureLoopRunner`), so no dashboard is needed to run a loop; model ids come from the engine (`lib/engine-models.js`, `aflt loop model`); validation warnings became quiet, structured objects.
- **A new start flow and live view.** `aflt wizard` and `n` in `aflt --interactive` ask start type, recipe, engine (Cursor or Copilot), model and project folder (prefilled with an unused name); everything else is on a summary screen. The neo-blessed TUI was replaced by an Ink live view of every project, with only the keys valid for the selected row.
- **The dashboard stops running loops.** `aflt dashboard --serve` is a viewer; `--run-loops` (and `--scheduler-dry-run`) are deprecated.
- **Follow-ups the same day.** `AFLT_SPACE` was removed (`aflt --interactive` ignores a global `--space`; every loop and wizard project carries its own space), then one token total for dashboard and TUI, live Cursor calls while a step runs, and a "last output N min ago" signal.
- **Same night.** Minutes after #36, [PR #37](https://github.com/wwlib/aflt/pull/37) (`aflt setup --force` reaches the Herdr installers) and [PR #38](https://github.com/wwlib/aflt/pull/38) (new Herdr panel screenshot and refreshed Herdr docs) merged (04:09Z on the 7th, 23:09 ET on the 6th).

Details are in [interactive-tui.md](interactive-tui.md), which is the user doc; the design record is [design/aflti-redesign.md](design/aflti-redesign.md).

From a registry that kept Cursor chats alive after reboot, aflt became the place that names spaces, runs multi-phase loops with real evals, records what the engines did, and hands a human (or another agent) a single command surface for the fleet.
