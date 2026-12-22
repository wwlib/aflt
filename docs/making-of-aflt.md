# Making of aflt

This is the history of the **aflt** project itself — how AgentFleet grew from a session registry into a fleet orchestrator with loops, spaces, and a terminal UI. It is not the loop review page (`aflt making-of` / dashboard **Making of**); that feature appears here only as a product beat. Sources: git history, merged PRs, CHANGELOG, and README. Current main is release **0.1.1**, the second npm release of `@wwlib/aflt` after the version was reset from 1.15.16 to 0.1.0: [PR #159](https://github.com/wwlib/aflt/pull/159) (`29eabc4`, 2026-12-21 22:41 -0500), right after the release PR [#158](https://github.com/wwlib/aflt/pull/158) (`a416f48`, 22:33 -0500).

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
| 2026-12-07 | Green CI, this page, quick start rebuilt around TUI screenshots, README trimmed to reference pages | PRs #39, #35, #40–#44 → v1.12.0 |
| 2026-12-09 | Loop eval / needs-human / protected-path fixes, every phase in History, named eval gates; dashboard serves by default; live view archive/delete and freeze fix | PRs #53–#63, #49 → v1.13.0, v1.14.0 |
| 2026-12-10 | Loops snapshot, cross-loop `waitFor`, `aflt loop reload` | PRs #64–#67 → v1.15.0 (`b19f051`) |
| 2026-12-10 (evening) | Docs sync; live view keys after a start flow; space memory at create; `aflt usage` across spaces | PRs #69, #75–#86 → v1.15.1–1.15.5 (`eb04917`) |
| 2026-12-12 | Zip and delete a space from the live view; `AGENTFLEET_HOME` internal, no default space; zip and git prechecks; wording; dashboard Usage view; `aflt space restore`; leftovers | PRs #87–#109 → v1.15.6–1.15.12 (`6f20b6c`) |
| 2026-12-12 (night) | `R` restores a zipped space in the live view | PRs #110, #111 → v1.15.13 (`99b6d2f`) |
| 2026-12-13–14 | Docs sync; fixes from an end-to-end run; zip & delete wording | PRs #112–#125 → v1.15.14–1.15.16 (`701e383`) |
| 2026-12-18 | Governance and release train; live view grouped by space; soft archive deprecated; eval-first recipes; sealed holdout; `loop continue --detach` | PRs #136–#147 |
| 2026-12-20 | Loop pause and progress fixes; shared loop prompts | PRs #152–#154 |
| 2026-12-21 | `@wwlib/aflt` on npm; version reset to 0.1.0, then 0.1.1 | PRs #155–#159 → 0.1.0, 0.1.1 (`29eabc4`) |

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
    7 Dec 2026 : Green CI and v1.12.0 : Quick start rebuilt, README split into reference pages
    9 Dec 2026 : Loop eval fixes and named gates, v1.13.0 : Dashboard serves by default, live view archive, v1.14.0
    10 Dec 2026 : Loops snapshot, waitFor, loop reload : v1.15.0
    10 Dec 2026 evening : Docs sync and live view key fix : aflt usage across spaces and v1.15.5
    12 Dec 2026 : Zip and delete a space, AGENTFLEET_HOME internal : Dashboard Usage view and aflt space restore : v1.15.12
    12 Dec 2026 night : R restores a space in the live view : v1.15.13
    13-14 Dec 2026 : End-to-end fixes and zip and delete wording : v1.15.16
    18 Dec 2026 : Live view grouped by space, eval-first recipes : Sealed holdout, soft archive deprecated
    20 Dec 2026 : Loop pause fix and shared loop prompts
    21 Dec 2026 : On npm as @wwlib/aflt : Version reset to 0.1.0, then 0.1.1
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

## Green CI, this page, and a shorter README — 7 December 2026

Main CI had been red since #36. [PR #39](https://github.com/wwlib/aflt/pull/39) (00:31 ET) adds `npm ci` to the workflow, so the optional `ink` / `react` and `ink-testing-library` are installed on the runners, and stubs the engine binaries in two `loop-model` runner tests that needed `cursor-agent` or `copilot` on PATH. Eight minutes later [PR #35](https://github.com/wwlib/aflt/pull/35) syncs the docs with #34 and #36, adds the README logo row (Grok Bot, Cursor, GitHub Copilot, OpenCode) and creates this page. [PR #40](https://github.com/wwlib/aflt/pull/40) (00:48 ET) releases **1.12.0** for #34–#39.

The rest of the day is docs:

- [PR #42](https://github.com/wwlib/aflt/pull/42) rebuilds [cli-quickstart-loops.md](cli-quickstart-loops.md) as a walkthrough of the Tile Quest RPG recipe from `aflt --interactive`, around 18 screenshots Andrew took of a `retro-rpg-tui` Copilot Auto run on 6 December (now in `docs/images/quickstart-loops/`), and swaps several README shots for them.
- [PR #41](https://github.com/wwlib/aflt/pull/41) puts a **Made with Grok Bot** badge first in the README badge row.
- [PR #43](https://github.com/wwlib/aflt/pull/43) (19:05 ET) cuts the README from 1002 to 169 lines without dropping content: reference sections move verbatim to 17 pages under `docs/reference/`, the dated "What's new" sections to [whats-new.md](whats-new.md), plus [features.md](features.md), [screenshots.md](screenshots.md) and [cli-commands-quickstart.md](cli-commands-quickstart.md). Seconds later, [PR #44](https://github.com/wwlib/aflt/pull/44) makes `aflt guide` serve those pages (`reference/<page>`, a generated `reference` index, `whats-new`, `features`, …).

![aflt live view showing the retro-rpg-tui loop running its first phase, with the phase list on the left and the detail pane on the right](images/quickstart-loops/07-live-view-running.png)
*The live view at the start of the `retro-rpg-tui` run (6 December 2026, step 1 of 11, Copilot Auto), one of the 18 screenshots behind the rebuilt loops quick start.*

## Loop fixes and a simpler dashboard — 9 December 2026

The morning answers issues found in real loop runs. [PR #54](https://github.com/wwlib/aflt/pull/54) (10:25 ET) finds the score JSON as the last complete object in mixed eval output (issue #45), renames `needs-human.json` to a resolved copy when a loop leaves `needs_human` (issue #47), and adds `!` exclusions and matched-pattern messages to `protected.paths` (part 1 of issue #46). [PR #53](https://github.com/wwlib/aflt/pull/53) shows command-only loop phases in History and Graph as dashed **no agent** rows and squares, and folds earlier runs of a loop under the current one as **previous run (stopped)** (issue #48). [PR #55](https://github.com/wwlib/aflt/pull/55) names every failed eval gate (`minOverall`, `minTiers`, `noRegress`, `passRegex`) in fix prompts, `needs-human.json` and the Loops tab, so a missing tier no longer looks like a passing score (issue #50). [PR #56](https://github.com/wwlib/aflt/pull/56) (16:00 ET) releases **1.13.0**; [PR #57](https://github.com/wwlib/aflt/pull/57) points the README badge at it.

The evening simplifies the dashboard and steadies the live view. [PR #49](https://github.com/wwlib/aflt/pull/49) makes plain `aflt dashboard` serve (`--serve` stays an alias) and stops giving new spaces a `dashboard.port`: one dashboard serves every space via `?space=`. [PR #59](https://github.com/wwlib/aflt/pull/59) turns a slow Copilot model check into a warning instead of a failed `loop init` (timeout 20 s → 60 s; passing checks cached for 7 days). [PR #61](https://github.com/wwlib/aflt/pull/61) adds archive (`A`, `v`, `u`) and delete (`D`, after typing the project name) to the live view. [PR #60](https://github.com/wwlib/aflt/pull/60) has the wizard start the shared dashboard and show its URL, and `d` starts it when none serves. [PR #62](https://github.com/wwlib/aflt/pull/62) fixes a live view that could freeze for good when a loop completed (a throw while drawing unmounted Ink and nothing noticed). [PR #58](https://github.com/wwlib/aflt/pull/58) leads the README install with `npm install -g github:wwlib/aflt` and opens the quick start with `aflt --interactive --view wizard`. [PR #63](https://github.com/wwlib/aflt/pull/63) (23:26 ET) releases **1.14.0**.

## Loops that wait and reload — 10 December 2026

Three features land in half an hour, then a release. [PR #64](https://github.com/wwlib/aflt/pull/64) (06:40 ET) lets `aflt dashboard --snapshot` capture the Loops view (`--view loops`, `--loop <name>`), with loop details embedded so the saved file works offline (issue #52). [PR #65](https://github.com/wwlib/aflt/pull/65) adds phase `waitFor` dependencies on other loops, phases or files in the same space: an unmet dependency keeps the loop at step `wait` with no agent call, and failures, cycles or a timeout go to `needs_human` (issue #51). [PR #66](https://github.com/wwlib/aflt/pull/66) adds `aflt loop reload`, which applies an operator's edit to a protected loop config between steps of a running loop instead of failing the phase (the rest of issue #46). [PR #67](https://github.com/wwlib/aflt/pull/67) (07:12 ET, `b19f051`) releases **1.15.0**.

## Usage across spaces — 10 December 2026, evening

After the first docs sync ([PR #69](https://github.com/wwlib/aflt/pull/69), 16:27 ET, 1.14.0 plus the loop features of the morning), the day turns to what real use shows. [PR #75](https://github.com/wwlib/aflt/pull/75) (16:41 ET, issue #74) fixes a live view that came back from a start flow but ignored every key: a progress spinner's prompt had paused stdin, and the handoff now resumes it; it ships with a test that runs the real live view inside a pseudo-terminal. [PR #78](https://github.com/wwlib/aflt/pull/78) (17:56 ET, issue #73) makes `aflt space create` seed the space's own memory repo and lets `aflt memory init` accept a folder that holds only aflt-made files. [PR #80](https://github.com/wwlib/aflt/pull/80) (18:29 ET, issue #77) prunes resolved `needs-human` files by the timestamp in their name, not by file time. [PR #82](https://github.com/wwlib/aflt/pull/82) (19:35 ET, issue #68) adds **`aflt usage`**: runs, tokens and duration per project, bot or model across every space, flagging non-Cursor models run through Cursor and subtotaling them as **Cursor Other Models**, the quota Andrew was watching; [PR #84](https://github.com/wwlib/aflt/pull/84) (19:54 ET) merges a model's slug and display-name forms into one row. Each fix is released at once as a patch: **1.15.1** to **1.15.5** ([PRs #76](https://github.com/wwlib/aflt/pull/76), [#79](https://github.com/wwlib/aflt/pull/79), [#81](https://github.com/wwlib/aflt/pull/81), [#83](https://github.com/wwlib/aflt/pull/83), [#86](https://github.com/wwlib/aflt/pull/86), the last at 20:18 ET).

## Zip, delete and restore a space — 12 December 2026

An end-to-end test run on 12 December, and the zip made from it, drive the day. [PR #89](https://github.com/wwlib/aflt/pull/89) (05:22 ET, issue #87) gives the live view **`S`**: pick a space, a check with nothing written, a zip in `~/aflt-archives`, a second check against it, then type the space's name to delete it; the live view never stops a process for you. [PR #90](https://github.com/wwlib/aflt/pull/90) (05:52 ET, issues #87 and #88) makes `AGENTFLEET_HOME` internal plumbing (a value exported in your shell now gets a warning and a `doctor` row) and says plainly that `~/.agentfleet` is the **fleet root**, not a default space (`aflt usage` labels it `(fleet root)`). [PR #99](https://github.com/wwlib/aflt/pull/99) (12:35 ET) checks for `zip` and `unzip` before `S` opens its picker and checks git's `user.name` and `user.email` before a recipe that commits starts. [PR #102](https://github.com/wwlib/aflt/pull/102) (16:13 ET, issue #97) fixes wording and number formats in the live view (`Started 09:08 · ran 1h 20m`, `Cost:`, `eval score 20`, `6.1M tok`), and [PR #101](https://github.com/wwlib/aflt/pull/101) (16:27 ET, issue #85) adds the **Usage** view to the dashboard, read through the same code as the CLI. [PR #103](https://github.com/wwlib/aflt/pull/103) (16:42 ET, issue #96) adds **`aflt space restore <zip>`**, the way back from a zip: it checks the archive before writing, never merges, and moves an overwritten space to `restore-backups` instead of deleting it. [PR #105](https://github.com/wwlib/aflt/pull/105) (17:30 ET, issues #95 and #98) makes a delete also remove the wizard's saved progress and the Doc Bot queue entries of the space (and say what it keeps), labels script and short-circuited steps honestly in the archive manifest, and gives a space's own memory repo a first commit and one commit per loop transition. The patch releases are **1.15.6** to **1.15.12** ([PRs #91](https://github.com/wwlib/aflt/pull/91), [#92](https://github.com/wwlib/aflt/pull/92), [#100](https://github.com/wwlib/aflt/pull/100), [#104](https://github.com/wwlib/aflt/pull/104), [#107](https://github.com/wwlib/aflt/pull/107), [#108](https://github.com/wwlib/aflt/pull/108), [#109](https://github.com/wwlib/aflt/pull/109)); the last is at 17:38 ET.

The day closes with the other half of `S`. [PR #110](https://github.com/wwlib/aflt/pull/110) (23:35 ET, issue #106) adds **`R`** to the live view: pick a zip or type a path, read in plain words what the restore will do, and press enter. [PR #111](https://github.com/wwlib/aflt/pull/111) (23:43 ET, `99b6d2f`) releases **1.15.13**.

## Rough edges from an end-to-end run — 13–14 December 2026

The 13th starts with docs: [PR #112](https://github.com/wwlib/aflt/pull/112) (18:18 ET) brings the user docs in line with #75 to #111, and [PR #113](https://github.com/wwlib/aflt/pull/113) (18:25 ET) releases it as **1.15.14**. A full run through the live view the same day turns up six rough edges, fixed together in [PR #120](https://github.com/wwlib/aflt/pull/120) (21:40 ET, issues #114 to #119): the zip & delete result now fits on screen in a notice; the live view's loop totals add the plan-writing usage of `aflt loop init`, so they agree with `aflt usage`; zip & delete removes the Cursor folder left behind for the space's `results/` folder when it holds nothing worth keeping; the restore preview counts chats per engine; `SPEC.md` starts from the brief; and the wizard's folder defaults to `~/aflt-projects/<name>` wherever aflt was started. [PR #121](https://github.com/wwlib/aflt/pull/121) (21:47 ET) releases **1.15.15**. The next morning [PR #124](https://github.com/wwlib/aflt/pull/124) (07:53 ET, issues #122 and #123) lays out the question before a delete as *Will remove:* / *Will keep:* lists and stops calling Cursor's `-results` folder empty, and [PR #125](https://github.com/wwlib/aflt/pull/125) (07:59 ET, `701e383`) releases **1.15.16**, the last 1.x tag.

## A bot-run project; spaces first in the live view — 18 December 2026

After three days without a merge, twelve PRs merge in under four hours. Two small fixes open the morning: `aflt space remove` takes a space that only holds what `space create` made, without `--force` ([PR #136](https://github.com/wwlib/aflt/pull/136), 08:33 ET, issue #126), and a `noRegress` phase keeps the baseline it started with across fix attempts instead of comparing against scores its own evals appended ([PR #137](https://github.com/wwlib/aflt/pull/137), issue #135). [PR #138](https://github.com/wwlib/aflt/pull/138) (08:50 ET, issue #134) adds **`aflt loop continue --detach`**. [PR #139](https://github.com/wwlib/aflt/pull/139) (10:20 ET) turns the repo into an open-source project run by bots: [GOVERNANCE.md](../GOVERNANCE.md), [ROADMAP.md](../ROADMAP.md), [CONTRIBUTING.md](../CONTRIBUTING.md), issue templates, Renovate, Changesets, and GitHub Actions that publish to npm through trusted publishing. From here, user-visible changes queue as changesets and ship in a release PR.

Fixes follow from the next queue of issues: `live-eval --write` commits `eval/history.jsonl` so a finished loop leaves a clean tree ([PR #140](https://github.com/wwlib/aflt/pull/140), issue #130); zip & delete finds the wizard's saved progress even when the project folder is gone ([PR #142](https://github.com/wwlib/aflt/pull/142), issue #127); and the Tile Quest brief gets a drop command, `$PORT` handling and milestones 0–7 ([PR #141](https://github.com/wwlib/aflt/pull/141), issue #133).

Then four larger changes land within an hour. [PR #147](https://github.com/wwlib/aflt/pull/147) (11:13 ET, issue #128) redesigns the live view around **spaces**: one header row per space with its folder and a short summary, its loops and chats nested under it, spaces that need you first, and `S` on a header to zip and delete that space. [PR #146](https://github.com/wwlib/aflt/pull/146) (11:35 ET, issue #131) makes loops **eval-first**: an `eval-spec` phase writes the fixtures from the spec right after `m0`, before any feature code, and `protected.pathFromPhase` locks them there, so the test cases cannot drift toward the code they judge. [PR #145](https://github.com/wwlib/aflt/pull/145) (11:49 ET, issue #129) deprecates per-session soft archive (it only set a flag) in favor of restorable `aflt space archive` zips, with `aflt space rehome --archived` to move old rows. [PR #143](https://github.com/wwlib/aflt/pull/143) (12:01 ET, issue #132) catches an agent that commits on its own during a loop phase. [PR #144](https://github.com/wwlib/aflt/pull/144) (12:21 ET) closes the day with **sealed holdout evaluation** for improving loops: `aflt holdout init|seal|score|status`, encrypted answers, a score that is reported every round but never chooses, and `readDeny` to fail a phase whose agent read sealed files.

## Loops that pause cleanly and share prompts — 20 December 2026

Three loop changes land in the afternoon. [PR #152](https://github.com/wwlib/aflt/pull/152) (14:57 ET, issue #148) makes `aflt loop pause` wait until a finished agent run or a scored eval is recorded, so resuming continues at the eval instead of prompting the agent again. [PR #153](https://github.com/wwlib/aflt/pull/153) (15:11 ET, issue #151) splits the progress line into the step's own time and the loop's total. [PR #154](https://github.com/wwlib/aflt/pull/154) (15:41 ET, issues #149 and #150) adds loop-wide prompt preambles, footers and `@include` lines, and makes `aflt loop reload` approve every prompt file a loop uses.

## On npm — 21 December 2026

The last day is about getting aflt onto the registry. [PR #155](https://github.com/wwlib/aflt/pull/155) (13:20 ET) renames the package to the scoped **`@wwlib/aflt`** and resets the version from 1.15.16 to **0.1.0** for its first publish, folding the queued changesets into a single 0.1.0 changelog section; the 1.15.x history stays below it. [PR #156](https://github.com/wwlib/aflt/pull/156) (19:03 ET) trims the tarball to the markdown docs that `aflt guide` prints, without the images. With the package live, [PR #157](https://github.com/wwlib/aflt/pull/157) (21:16 ET) makes `npm install -g @wwlib/aflt` the first install command in every guide and adds a patch changeset to test publishing from CI; the release workflow's *version packages* PR, [#158](https://github.com/wwlib/aflt/pull/158) (22:33 ET), turns it into **0.1.1**, and [PR #159](https://github.com/wwlib/aflt/pull/159) (22:41 ET, `29eabc4`) syncs the lockfile and tidies the changelog.

From a registry that kept Cursor chats alive after reboot, aflt became the place that names spaces, runs multi-phase loops with real evals, records what the engines did, and hands a human (or another agent) a single command surface for the fleet.
