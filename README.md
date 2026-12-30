<p align="center">
  <img src="assets/logo.png" alt="aflt / AgentFleet" width="112" height="112"/>
</p>

<p align="center"><strong>aflt</strong> / AgentFleet — track, resume, and orchestrate Cursor, Copilot &amp; OpenCode CLI agents</p>

<p align="center">
  <a href="https://grok.com/product/bot" title="Grok Bot"><img src="docs/images/logos/grok-bot-badge.svg" alt="Grok Bot" height="36"/></a>
  &nbsp;&nbsp;
  <a href="https://cursor.com" title="Cursor"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/logos/cursor-icon-light.svg"/><img src="docs/images/logos/cursor-icon-dark.svg" alt="Cursor" height="36"/></picture></a>
  &nbsp;&nbsp;
  <a href="https://github.com/features/copilot" title="GitHub Copilot"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/logos/copilot-icon-for-dark-bg.svg"/><img src="docs/images/logos/copilot-icon-for-light-bg.svg" alt="GitHub Copilot" height="36"/></picture></a>
  &nbsp;&nbsp;
  <a href="https://opencode.ai" title="OpenCode"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/logos/opencode-logo-for-dark-bg.svg"/><img src="docs/images/logos/opencode-logo-for-light-bg.svg" alt="OpenCode" height="36"/></picture></a>
</p>

<p align="center">
  <img alt="Made with Grok Bot" src="https://img.shields.io/badge/Made%20with-Grok%20Bot-black"/>
  <img alt="Node 20.10+" src="https://img.shields.io/badge/node-%3E%3D20.10-brightgreen?logo=node.js&logoColor=white"/>
  <img alt="version 0.1.1" src="https://img.shields.io/badge/version-0.1.1-blue"/>
  <img alt="2151 tests passing" src="https://img.shields.io/badge/tests-2151%20passing-success"/>
  <img alt="macOS | Linux untested" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20untested-lightgrey"/>
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-yellow"/>
</p>

`aflt` is the main command; `af` and `agentfleet` are aliases that run the same CLI.

**Latest (0.1.1):** aflt is on npm as [`@wwlib/aflt`](https://www.npmjs.com/package/@wwlib/aflt) (`npm install -g @wwlib/aflt`). The version was reset to 0.1.0 for that first publish; the earlier 1.15.x releases stay in the changelog. 0.1.0 also brought a live view grouped by space, with loops and chats nested under each space (#147); eval-first loop recipes that write the eval fixtures (`eval-spec`) before feature work (#146); sealed holdout evaluation (`aflt holdout`, #144); `aflt loop continue --detach` (#138); shared loop prompts and prompt-file approval in `aflt loop reload` (#149, #150); and the deprecation of per-session `aflt archive` in favor of `aflt space archive` zips (#145) — [what's new](docs/whats-new.md) · [CHANGELOG](CHANGELOG.md)

## Quick start

1. **Install** from npm: `npm install -g @wwlib/aflt` (GitHub or checkout options: [Install](#install)). You also need an engine CLI installed and signed in: Cursor (`cursor-agent`) or GitHub Copilot (`copilot`).
2. **Open the wizard:** `aflt --interactive --view wizard` (needs a terminal). Plain `aflt --interactive` opens the main live view instead; press `n` there to start the wizard.
3. **Set up the loop:** choose *A loop from a recipe*, pick a recipe (*Quick CLI example* is short; *Tile Quest RPG example* builds a game), then the agent, the model and the project folder, and **Start**. The loop keeps running in the background and the live view comes back with it selected.

![Start flow: What do you want to start? A loop from a recipe is selected](docs/images/quickstart-loops/01-wizard-start-type.png)

**→ Step-by-step walkthrough with screenshots: [docs/cli-quickstart-loops.md](docs/cli-quickstart-loops.md)** (Tile Quest RPG from the live view, the dashboard, `aflt making-of`, then hello-aflt from the CLI). New to aflt? The [tutorial](docs/tutorial/README.md) goes beginner → advanced in a throwaway space. Prefer plain commands? See the [command-line quick start](docs/cli-commands-quickstart.md).

## Why aflt

CLI coding agents are powerful but ephemeral: chat IDs live in engine-local stores, terminals die on reboot, and a controller (script, bot, master agent) cannot babysit a TUI. aflt keeps a small local registry under `~/.agentfleet`, reopens the right chat in the right place, runs headless one-shots that capture output, and orchestrates master → worker fleets and long-running loops. It turns agent work from a pile of terminal tabs into something **trackable, resumable, measurable, and auditable**.

- **Lost sessions** — one registry (title, folder, branch, engine); `aflt resume` reopens the right chat.
- **Fleet visibility** — the live view, dashboard, Herdr panel and `aflt ls` show who is working, waiting, idle or done.
- **Reliable delegation** — `spawn` / `wait` / `result` / `send` with structured handoffs and freshness checks.
- **Long, unattended builds** — loops with real eval checks, fix retries, approval gates, budgets and protected files.
- **Cost transparency** — recorded tokens, credits and dollars per call, phase and loop; `aflt loop status` shows token budget caps versus usage (including cache reads) and when a cap was exceeded.
- **Memory across sessions** — memory repo, Doc Bot, status notes and turn capture.
- **Isolation** — named spaces, isolation warnings and protected paths keep experiments apart from real work.
- **Engine neutrality** — the same workflow on Cursor, Copilot or OpenCode, with engine failover.

Long form: [docs/features.md](docs/features.md). **For AI agents:** [AGENTS.md](AGENTS.md) — install, commands, engines, and how to delegate or orchestrate work from Cursor, Copilot, or OpenCode CLI.

## Features at a glance

- **Registry** — atomic `sessions.json` plus runs/, results/, plans/, messages/, docs/ under the space folder.
- **Engines** — Cursor CLI, GitHub Copilot CLI and OpenCode; precedence `--engine` → `AGENTFLEET_ENGINE` → `config.json` → `cursor`.
- **Modes** — interactive (Herdr by default when `hc` is on PATH) or headless `aflt run` / `spawn`.
- **Live view and wizard** — `aflt --interactive` shows every space, with its loops (and their steps) and chats nested under it; `n` or `aflt wizard` starts a recipe or a one-off task; `S` zips a whole space and deletes it (it checks for `zip` and `unzip` first, asks before deleting, and stops nothing for you); `R` brings a zipped space back (pick a zip from `~/aflt-archives` or type a path, read what it will do, then confirm); the wizard checks your git `user.name` / `user.email` before its first commit and tells you how to set them.
- **Herdr** — `hc` terminals, desktop app spaces/tabs, the bundled `af-sessions` panel, in-tab reboot recovery.
- **Orchestration** — `aflt master`, `spawn [--detach]`, `children`, `wait`, `result [--require-fresh]`, `tail`, `send`, `stop`.
- **Loop** — `aflt loop` multi-phase eval/fix runner with `run`, `script` and `plan-next` phases ([hello-aflt](examples/loops/hello-aflt/) example).
- **Making of** — `aflt making-of <loop>`: every AI call, commit, diff and artifact of a loop run, with recorded cost.
- **Eval** — `aflt eval measure` / `score` / `report` / `gate` / `plateau` and a self-improve loop example.
- **Holdout** — `aflt holdout init` / `seal` / `score` / `status` and a `holdout` block in `loop.json` for report-only sealed evaluation ([how-to](docs/how-to/holdout-evaluation.md)).
- **Projects** — optional `session.project`, `aflt ls --project`, `aflt timeline`, `aflt projects`.
- **Model usage** — `aflt usage`: which projects, bots and models ran across every space, with non-Cursor models run through Cursor flagged and subtotaled (Cursor Other Models).
- **Live dashboard** — `aflt dashboard` / `--snapshot`: history-first activity UI, Graph, Loops and Usage views (a viewer; Usage shows the data of `aflt usage` across every space).
- **Memory** — opt-in `aflt memory` repo: per-project timelines and a root `DASHBOARD.md` in a local git tree; new spaces get their own, set up at `aflt space create`.
- **Messaging** — opt-in `aflt msg` / `inbox` / `thread` and a stdio MCP server (`aflt mcp`) for Copilot and Cursor.
- **Documentarian** — opt-in `aflt docs`, run once after a headless master or `aflt wait --docs`.
- **Agent docs** — opt-in `agentDocs`: safe-boundary checkpoints, note ack, retry/backoff, batched Doc Bot notify.
- **Spaces** — `--space NAME` isolated fleet homes; **`aflt space archive`** writes a restorable zip (`--project NAME` archives one project's sessions then retires the temp space); `aflt space list|create|restore|retire|rehome|…`; per-session `aflt archive` / `unarchive` are deprecated (use rehome → space archive → retire, or `purge`); the live view's `S` does archive + checked retire in one guided flow (it names what it removes besides the space and what it keeps; your project folders stay), and `aflt space restore <zip>` brings an archived space back (same name or `--as NEW-NAME`; never over an existing space unless you pass `--overwrite`). The live view's `R` does the same in one guided flow: it shows what it will do before writing anything, asks for a new name when the space already exists, and only replaces one if you choose that (the old folder is moved to `~/.agentfleet/restore-backups`, not deleted).
- **Ops** — `aflt setup`, `import`, `doctor`, `notify test`, `service`, `purge` / `orphans`, `turns backfill`; `--json` / `--dry-run`.

## Screenshots

![aflt live view — project retro-rpg-tui, loop running m0-init](docs/images/quickstart-loops/07-live-view-running.png)
*Live view after the Tile Quest RPG start flow creates `retro-rpg-tui`: the loop is running **m0-init** (step 1 of 11), Copilot · Auto. Press `n` to start something new; `d` opens the dashboard (starting it if needed); `M` opens the making-of page.*

![aflt dashboard — star graph of retro-rpg-tui with the live view, every phase completed](docs/images/quickstart-loops/12-dashboard-graph-finished.png)
*Graph view of the finished loop: the project, its loop master and one completed node per phase session. The live view on top shows the loop finished (37m 46s, 22.9M tokens, 11 runs).*

![Making-of page for the completed retro-rpg-tui loop: summary tiles, a colored phase timeline and the per-phase table](docs/images/quickstart-loops/13-making-of-complete.png)
*Making of for the same loop: 389 AI calls, 600 tool calls, 21.89M input tokens, 186.7k output tokens, 11 commits.*

![Tile Quest: the wanderer in Brackenford, quest Speak with the elder](docs/images/quickstart-loops/15-tile-quest-town.png)
*The Tile Quest RPG this recipe builds (`npm start`, default `http://127.0.0.1:8812/`).*

More (History, Sessions, Loops, Herdr panel, tile-dungeon runs, making-of with Copilot costs): [docs/screenshots.md](docs/screenshots.md).

## Install

The npm package is **`@wwlib/aflt`** ([npmjs.com/package/@wwlib/aflt](https://www.npmjs.com/package/@wwlib/aflt)). It needs **Node ≥ 20.10** and **git**:

```bash
npm install -g @wwlib/aflt

# Same package from GitHub:
# npm install -g github:wwlib/aflt

# Contributors, from a checkout:
# git clone https://github.com/wwlib/aflt && cd aflt && npm install && npm link
# or, instead of npm link, make bin/af.js executable and symlink the three command names:
# chmod +x bin/af.js
# for n in agentfleet af aflt; do ln -sfn "$(pwd)/bin/af.js" ~/.local/bin/$n; done
```

`aflt`, `af` and `agentfleet` all run `bin/af.js`. Make sure the npm global bin directory (or `~/.local/bin` for symlinks) is on your `PATH`; aflt never edits your shell rc. Check with `aflt --version`, then optionally `aflt setup` (a preview; `--apply` to make changes) and `aflt doctor`. Engines, Herdr, bash completion and migration notes: [docs/reference/install.md](docs/reference/install.md).

## Architecture

You, a script, a bot or a master agent call the `aflt` CLI. It keeps the registry under the space folder, launches or resumes the engine CLIs in Herdr, tmux, iTerm2, WezTerm or the current terminal, runs headless one-shots, and adds orchestration, loops, and opt-in messaging and docs on top. The master → workers flow is in [docs/reference/orchestration.md](docs/reference/orchestration.md).

<p align="center">
  <img src="assets/architecture.png" alt="aflt architecture: controller → aflt CLI → registry, engines, Herdr, orchestration, opt-in messaging and docs" width="900"/>
</p>

## Docs

| Topic | One-line description | Link |
|-------|----------------------|------|
| Tutorial | Beginner → advanced, in a throwaway `--space tutorial` | [docs/tutorial/README.md](docs/tutorial/README.md) |
| Live-view quick start | Tile Quest RPG from the live view, dashboard, `aflt making-of`; hello-aflt from the CLI | [docs/cli-quickstart-loops.md](docs/cli-quickstart-loops.md) |
| Command-line quick start | Sessions, headless runs, a looped project and master + workers as plain commands | [docs/cli-commands-quickstart.md](docs/cli-commands-quickstart.md) |
| Live view | `aflt --interactive` layout, keys and start flow ([design record](docs/design/aflti-redesign.md)) | [docs/interactive-tui.md](docs/interactive-tui.md) |
| Wizard recipes | `aflt wizard` recipes and the start flow | [docs/wizard-recipes.md](docs/wizard-recipes.md) |
| Features | Long-form "why aflt" and the full features table | [docs/features.md](docs/features.md) |
| Screenshots | Full gallery with captions | [docs/screenshots.md](docs/screenshots.md) |
| Install details | Machine setup, engines, bash completion, migration, doctor | [docs/reference/install.md](docs/reference/install.md) · [completions/af.bash](completions/af.bash) |
| Setup (work computer) | Environment setup, Herdr, troubleshooting | [docs/SETUP.md](docs/SETUP.md) |
| Sessions & registry | Space folder layout, session fields, project names, STATUS vs HERDR | [docs/reference/sessions.md](docs/reference/sessions.md) |
| Session lifecycle | `new` / `ls` / `resume` / `rm` / `purge` / `orphans`, dashboard details, project docs, turn capture | [docs/reference/session-lifecycle.md](docs/reference/session-lifecycle.md) |
| Engines | Cursor, Copilot and OpenCode flags; headless vs interactive; engine × mode capabilities and `aflt wait` outcomes | [docs/reference/engines.md](docs/reference/engines.md) · [docs/CAPABILITIES.md](docs/CAPABILITIES.md) |
| Herdr integration | Labels, adopt, reboot recovery, resume backends; the aflt sessions panel mod (`RECIPE.md`) and its layout | [docs/reference/herdr.md](docs/reference/herdr.md) · [herdr/mods/af-sessions](herdr/mods/af-sessions) · [herdr/layouts/af.json](herdr/layouts/af.json) |
| Orchestration | Master → workers: spawn, wait, result, handoffs, launch env | [docs/reference/orchestration.md](docs/reference/orchestration.md) |
| Loop runner | Loop definitions, phases, gates, budgets, continue, diagnosis, making-of, service | [docs/reference/loop-runner.md](docs/reference/loop-runner.md) |
| Named spaces | Isolated fleet homes: create, archive, restore, retire, rehome; how to retire and restore a space safely | [docs/reference/named-spaces.md](docs/reference/named-spaces.md) · [retire a space](docs/how-to/retire-a-space.md) |
| Self-eval | `aflt eval measure` / `score` / `gate` / `plateau`; the self-improve loop runbook and design notes | [docs/reference/self-eval.md](docs/reference/self-eval.md) · [runbook](docs/self-improve-runbook.md) · [design](docs/self-improving-loop-design.md) |
| Copilot live test | Copilot-only work Mac: validate, dry-run and a live `hello-aflt` run with `--fresh` | [docs/copilot-live-test.md](docs/copilot-live-test.md) |
| Agent docs | Opt-in `agentDocs` checkpoints and batched Doc Bot notify | [docs/reference/agent-docs.md](docs/reference/agent-docs.md) |
| Messaging | Opt-in `aflt msg` / `inbox` / tasks / wake dispatch / MCP | [docs/reference/messaging.md](docs/reference/messaging.md) |
| Documentarian | Opt-in `aflt docs` worker and `--status` | [docs/reference/documentarian.md](docs/reference/documentarian.md) |
| Import | Register existing Cursor and Copilot chats | [docs/reference/import.md](docs/reference/import.md) |
| Doctor, setup, JSON, dry-run | `aflt setup`, `aflt doctor`, `aflt notify test`, `--json`, `--dry-run` | [docs/reference/setup-doctor.md](docs/reference/setup-doctor.md) |
| Configuration | `.agentfleet.json`, `config.json`, notify, environment variables; project↔repo metadata schema | [docs/reference/configuration.md](docs/reference/configuration.md) · [docs/PROJECT-REPO-METADATA.md](docs/PROJECT-REPO-METADATA.md) |
| Model usage | `aflt usage`: runs, tokens and duration per project, bot or model across every space; Cursor Other Models subtotal | [docs/reference/model-usage.md](docs/reference/model-usage.md) |
| Command reference | Every command with its purpose; exit codes | [docs/reference/command-reference.md](docs/reference/command-reference.md) |
| Caveats | Known limits (full list) | [docs/reference/caveats.md](docs/reference/caveats.md) |
| For AI agents | Install, commands, engines, delegation and orchestration from an agent | [AGENTS.md](AGENTS.md) |
| What's new / CHANGELOG | Narrative highlights by date; versioned release notes | [docs/whats-new.md](docs/whats-new.md) · [CHANGELOG.md](CHANGELOG.md) |
| Making of aflt | The project's own story | [docs/making-of-aflt.md](docs/making-of-aflt.md) |
| Loop examples | `hello-eval`, `plan-next`, `self-improve`, [`hello-aflt`](examples/loops/hello-aflt/README.md), [`hello-aflt-seeded`](examples/loops/hello-aflt-seeded/README.md) | [examples/loops/](examples/loops/) |

The reference pages in the table (`docs/reference/*.md`) plus `whats-new`, `features`, `screenshots` and the command-line quick start are printable with `aflt guide` (for example `aflt guide reference/loop-runner`); `aflt guide reference` is the index.

**Every command** (purpose of each in the [command reference](docs/reference/command-reference.md); flags in `aflt help`): `--interactive`, `wizard`, `init`, `new`, `add`, `import`, `import-file`, `ls`, `sync`, `timeline`, `projects`, `usage`, `dashboard`, `making-of`, `turns`, `memory`, `run`, `log`, `master`, `spawn`, `children`, `wait`, `result`, `tail`, `send`, `stop`, `docs`, `msg`, `inbox`, `thread`, `task`, `mcp`, `resume`, `pick`, `adopt`, `cwd` / `set-cwd`, `engine` / `cursor` / `copilot` / `opencode`, `rename`, `note`, `done`, `archive` / `unarchive` (deprecated; use `space archive`), `rm`, `purge`, `orphans`, `export`, `which-backend`, `setup`, `herdr-templates`, `herdr-app`, `doctor`, `notify`, `loop`, `models`, `service`, `space` (`list` / `ls` / `create` / `current` / `remove` / `archive` / `restore` / `retire` / `rehome`), `holdout` (`init` / `seal` / `score` / `status`), `eval`, `guide`, `version`, `help`.

## Tests

```bash
npm test
```

The hermetic suite uses the Node test runner; the opt-in live `create-chat` smoke test requires a real `cursor-agent`. Coverage includes registry, engines, Herdr backends and the aflt sessions panel space picker, orchestration, messaging, MCP, docs and tutorial commands, project/timeline, project memory, live dashboard (local-time stamps, Stop state, loop credits), loops (active-time budget, script phases, verify tiers, commit gate, escalation, failover, hello-aflt and hello-aflt-seeded), making-of, usage, named spaces, eval, dry-run purity, interactive rm/stop pickers, and hermetic throwaway-home fixtures.

## Contributing

aflt is an open-source, **bot-run** project under [GOVERNANCE.md](GOVERNANCE.md). See [CONTRIBUTING.md](CONTRIBUTING.md) for issues, PRs, and `npm test`. Priorities: [ROADMAP.md](ROADMAP.md).

## Versioning and releases

aflt uses [Semantic Versioning](https://semver.org/): patch for fixes, minor for backward-compatible features, major for breaking changes. Changes collect under **Unreleased** in [CHANGELOG.md](CHANGELOG.md); the Changesets release workflow turns them into versioned releases published to npm as `@wwlib/aflt` (the legacy `vX.Y.Z` tag path still works); see [RELEASING.md](RELEASING.md). Check what a machine runs with `aflt --version` or `aflt doctor`.

## License

[MIT](LICENSE) © 2026 Andrew Rapo.

## Caveats

- Resume with the **same cwd/workspace** the chat was created in.
- Primary development target is **macOS**. Linux is untested here; `tmux` / `plain` resume backends are portable.
- Cursor does not emit OSC 7501 — interactive `aflt wait` cannot detect turn-complete for Cursor (timeout or terminal exit).
- Full list: [docs/reference/caveats.md](docs/reference/caveats.md).
