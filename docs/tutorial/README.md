# aflt tutorial

A beginner-to-advanced walkthrough of **aflt** (AgentFleet): install, first run, dashboard, Herdr, memory, notify, messaging, cleanup, loops, eval, and named spaces.

This tutorial is for humans and for agents that help humans. Flag lists and defaults come from `aflt help` (`bin/af.js` USAGE) and the implementation — not from guesswork. Prefer **`aflt help`** (or `aflt` with no args) for the full usage text. Subcommand `--help` and `-h` print help and exit `0` without creating sessions, writing files, or launching engines.

## How to follow along

Create a **throwaway space** first so you never touch your real fleet state:

```bash
aflt space create tutorial
# then pass --space tutorial on every command
```

That isolates registry, config, memory, and LaunchAgent label under `~/.agentfleet/spaces/tutorial`. Select spaces only with `--space` or the project's `.agentfleet.json`; the CLI sets up the fleet folder itself for the processes it starts. If `AFLT_MEMORY_REPO` is set, it also overrides the space's memory path; unset it to keep tutorial notes out of your usual memory repo. Notify starts **off**. A named space isolates fleet state, not engine tools or shared Herdr configuration. When you are done, see [11 — Named spaces](11-spaces.md) for safe removal (`aflt space remove tutorial --force` only after you intend to delete that throwaway tree).

## Suggested reading order

| # | Chapter | Topics |
|---|---------|--------|
| 00 | [Overview](00-overview.md) | What aflt is / is not; sessions, engines, spaces, memory, dashboard, loops, eval |
| 01 | [Install and setup](01-install.md) | npm install, checkout or fork install, PATH, `aflt doctor`, `aflt setup`, engines, completion |
| 02 | [First session and run](02-first-run.md) | `new` / `run` / `resume` / `ls` / logs / timeouts / headless vs interactive |
| 03 | [Dashboard](03-dashboard.md) | `aflt dashboard`, History/Graph/Loops/Usage, Gantt, snapshot, `aflt service` |
| 04 | [Herdr](04-herdr.md) | Panel, mod/layout paths, registry relationship; link to SETUP / RECIPE |
| 05 | [Memory and docs](05-memory.md) | Memory repo, timeline, turns backfill, Doc Bot, documentarian / agentDocs |
| 06 | [Notify](06-notify.md) | Webhooks, events, secrets, space default off |
| 07 | [Messaging](07-messaging.md) | Opt-in `msg` / `inbox` / `thread` / MCP |
| 08 | [Purge and orphans](08-purge.md) | `purge` / `rm` / `orphans`; dry-run first; keep a copy with `space archive` (per-session `archive` is deprecated) |
| 09 | [Loops](09-loops.md) | validate / dry-run / status; examples; script phases; gates; plan-next; making-of |
| 10 | [Eval](10-eval.md) | measure / score / report / gate / plateau; RUBRIC GUARD; eval-first loops; sealed holdout (`aflt holdout`) |
| 11 | [Named spaces](11-spaces.md) | `--space`; create / list (ls) / current / remove; archive / restore / retire (`S` and `R` in the live view); rehome; Herdr space picker |
| 12 | [Token usage](12-token-usage.md) | Per-turn `usage`, `usage-summary.json`, Copilot credits, recorded calls, History, memory rollup; `aflt usage` across spaces |
| 13 | [Troubleshooting](13-troubleshooting.md) | Timeouts, PATH, no pkill, prompts from files, FAQ |
| 14 | [New looped project](14-new-project.md) | Optional `aflt wizard quick-example`; then `aflt init` / `--guidance` / `--existing` / `--isolated`, `aflt loop init` (eval-first: `eval-spec` before features), approval gate order, cost at the gate |

## Deeper docs (do not duplicate here)

- [docs/SETUP.md](../SETUP.md) — environment, Herdr, work-computer install, troubleshooting depth
- [docs/CAPABILITIES.md](../CAPABILITIES.md) — engine × mode matrix and `aflt wait` outcomes
- [docs/PROJECT-REPO-METADATA.md](../PROJECT-REPO-METADATA.md) — project↔repo schema
- [docs/cli-quickstart-loops.md](../cli-quickstart-loops.md) — start the Tile Quest RPG recipe from the live view, watch it, review it with `aflt making-of`; CLI hello-aflt is in the same page
- [docs/interactive-tui.md](../interactive-tui.md) — `aflt --interactive` live view and the `aflt wizard` start flow; recipes: [docs/wizard-recipes.md](../wizard-recipes.md)
- [docs/self-improve-runbook.md](../self-improve-runbook.md) — self-improving loop in a worktree
- [docs/copilot-live-test.md](../copilot-live-test.md) — Copilot-only work Mac: validate / dry-run / live `hello-aflt`
- [AGENTS.md](../../AGENTS.md) — agent-oriented command guide
- [CHANGELOG.md](../../CHANGELOG.md) — release notes
- [docs/making-of-aflt.md](../making-of-aflt.md) — the history of aflt, from inception to now
- [README.md](../../README.md) — product overview; dashboard screenshots in [docs/images/](../images/)

Screenshots that may help while you read:

- [dashboard-graph.png](../images/dashboard-graph.png) — Graph view
- [dashboard-history.png](../images/dashboard-history.png) — History Gantt
- [dashboard-sessions.png](../images/dashboard-sessions.png) — Sessions overview (project usage with Copilot credits and $)
- [herdr.png](../images/herdr.png) — Herdr with the aflt sessions panel, space picker, and a Copilot tab
- [dashboard-loops.png](../images/dashboard-loops.png) — Loops view (hello-aflt run)
- [dashboard-loops-copilot.png](../images/dashboard-loops-copilot.png) — Loops view with Copilot credits and $
- [dashboard-history-loop.png](../images/dashboard-history-loop.png) — a loop's phase sessions in History
- [making-of.png](../images/making-of.png) — `aflt making-of` page (Cursor run)
- [making-of-copilot-costs.png](../images/making-of-copilot-costs.png) — making-of with Copilot credits and $ per phase
- [tile-dungeon-scratch.png](../images/tile-dungeon-scratch.png) — the game the hello-aflt loop built
