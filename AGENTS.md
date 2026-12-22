# AGENTS.md — using AgentFleet (`aflt`) from an AI coding agent

This guide is for **AI coding agents** (GitHub Copilot CLI, Cursor CLI / `cursor-agent`, and orchestrators that shell out to them). It is the practical companion to the human-oriented [README](README.md). Flag lists and exit codes come from `aflt help` (`bin/af.js` `USAGE`) and the implementation; do not invent flags.

`aflt` is the **primary command**. `af` and `agentfleet` are aliases for the same CLI (`bin/af.js`). The product name is **AgentFleet**. Internal names are unchanged: `~/.agentfleet`, `AGENTFLEET_*`, `.agentfleet.json`, MCP server name `af`, Herdr mod `af-sessions`. The npm package name is **`@wwlib/aflt`** (homepage [aflt.dev](https://aflt.dev)).

**New agent? Run `aflt guide start` first** — a ~6 KB primer (what aflt is, rules, core workflows, which guide to read next). This file is the long reference; search it rather than reading it whole.

Prefer **`aflt help`** (or `aflt` with no args) for the full usage text. **`aflt guide [<name>] [--path|--url] [--json]`** lists and prints the guides shipped with the installed aflt (`start`, `loop-guide`, `agents`, `readme`, `orchestrator`, `setup`, `tutorial/09-loops`, `how-to/…`, `reference`, `reference/<page>`, `whats-new`, `features`, `screenshots`, `cli-commands-quickstart`, …; listing shows each size; `aflt guide readme` appends the reference-page list); use it instead of searching for the npm install folder. `aflt <command> --help` and `-h` now print help and exit `0` with no side effects (no sessions, files, or engine spawn).

Human overview: [README.md](README.md) (dashboard screenshots in `docs/images/`; regenerate with `npm run screenshots` against a running `aflt dashboard`). Release notes: [CHANGELOG.md](CHANGELOG.md).

**Tutorial for humans (and agents helping them):** [docs/tutorial/README.md](docs/tutorial/README.md) — beginner → advanced; create a throwaway `aflt space create tutorial` first so you never write into an unnamed fleet root.

## What's new (2026-12-04, 1.11.0)

- **`aflt --interactive` TUI** (since replaced by the Ink live view; see *Live view (PR 7)* below; the old neo-blessed Wizard tab is gone, and `--view wizard` now opens the clack start flow right away, the same as pressing `n`) — optional neo-blessed terminal UI (`npm i neo-blessed`, an `optionalDependency`; without it the command prints an install hint) for fleet sessions, loops, alerts, session detail with incremental log tail, and headless run / send / resume / stop through library paths (`lib/headless-run.js`, `lib/session-control.js`, `lib/supervise-headless.js`, `lib/engine-chat.js`, `lib/herdr-launch.js`, extracted from `bin/af.js`). Requires a TTY on stdin and stdout (non-TTY exits `1` with a message, never hangs); honors `--space`; `--view wizard` opens the clack start flow (same as `n`). Global `-i` is unchanged (resume/import picker). Docs: `docs/interactive-tui.md`. Tests: `test/interactive.test.js`, `test/interactive-keys.test.js`.
- **`aflt wizard`** — data-driven multi-step project recipes (built-in `retro-rpg-example`; user JSON in `$AGENTFLEET_HOME/recipes/`): `aflt wizard --list [--json]`, `aflt wizard <recipe> [--set name=value ...] --dry-run --print [--json]` (no execution); bare `aflt wizard` on a TTY opens the Wizard tab (now the clack start flow; see *Start flow* below). Recipe `loopInitVars` (or all variables) become `aflt loop init --var k=v`; `aflt init` always binds `--space {project}`; optional `tokenBudget` (default unlimited) pins `budget.maxTokens` after loop init; `plannedPhaseGate` default `none` (Do not disturb) clears phase approve gates on pin. Docs: `docs/wizard-recipes.md`. Tests: `test/wizard*.test.js`.
- **Loop behavior changes** — default engine idle timeout is now **900 s (15 min)**, was 1200 s (also read from `budget.idleTimeoutSec` and `config.json` `loop.idleTimeoutSec`; `0` = off); stalled phases record `loop.phase.stalled`. `loop init` Cursor/Copilot build and plan model defaults are `auto`; `loop init` policy requires one build phase per milestone and protected paths `.agentfleet/**`, `eval/fixtures/**`, `scripts/eval/**`. Making-of links carry `?space=`. Tests: `test/loop-stall.test.js`, `test/making-of-space.test.js`.
- **Test guard** — `test/_setup.js` fails any test file that changes the real `~/aflt-projects/retro-rpg`; tests must pass a temp HOME/`AGENTFLEET_HOME`.

## What's new (1.15.15 to 0.1.1)

Main is at **0.1.1** (`package.json`; `aflt --version` prints `aflt 0.1.1`). aflt is published on npm as **`@wwlib/aflt`**: the version was reset to **0.1.0** (2026-12-21) for that first publish, and 0.1.1 followed the same day. The 1.15.x releases before the reset stay in [CHANGELOG.md](CHANGELOG.md) below `## 0.1.0`. This list covers 1.15.15, 1.15.16 (#122 and #123 are in the next section), 0.1.0 and 0.1.1:

- **npm package and version reset (#155, #156, #157, #158)** — the package is `@wwlib/aflt` (`publishConfig.access: public`; bins `aflt`, `af`, `agentfleet` unchanged); version reset from 1.15.16 to 0.1.0 for the first registry publish, then 0.1.1 through the Changesets release workflow (npm trusted publishing / OIDC). The tarball ships `docs/**/*.md` (for `aflt guide`) but not `docs/images/**` or `assets/` (`test/package-files.test.js`). Install docs lead with `npm install -g @wwlib/aflt`; `npm install -g github:wwlib/aflt` and a checkout (`npm link`) remain alternatives.
- **Live view grouped by space (#147, issue #128)** — `lib/interactive/live/rows.js` builds one header row per space (`row.type === 'space'`: name, project folder when known, a rollup such as *2 need you · 1 running · 2 chats*); spaces that need you sort first and start expanded, quiet or all-finished spaces start collapsed. Under each space: its loops (foldable into steps; finished loops start folded), then other sessions labelled *chat ·* status. On a space header `keymap.js` `spaceKeys` offers `enter` fold, `S` zip & delete for that space (`type: 'space-retire'`) and `d`; the global `S` picker is hidden there. The detail pane shows **Home** (space) and **Folder**, and **Project** only when it differs from the space. There is no `A` key (see #145). Docs: `docs/interactive-tui.md`. Tests: `test/interactive-live-space-layout.test.js`, frame `test/fixtures/aflti-live-frame.txt`.
- **Per-session soft archive deprecated (#145, issue #129)** — `aflt archive` / `aflt unarchive` print a deprecation warning (`lib/session-soft-archive.js`; `deprecated` in `--json`) and only set or clear the registry flag; the dashboard and live view no longer offer per-session Archive. Restorable copies are `aflt space archive` zips: `aflt space rehome [--from <space>] --archived --to <name>-archived`, then `aflt space archive <name>-archived`, then `aflt space retire` or `aflt purge`; one project: `aflt space archive <space> --project NAME`. Legacy rows still show with `aflt ls --archived` and the live view's `v`. Tests: `test/session-archive-deprecation-129.test.js`, `test/space-archive-project-129.test.js`.
- **Eval-first build recipes (#146, issue #131)** — `aflt loop init` drafts `m0` → **`eval-spec`** (writes `eval/fixtures/**` from SPEC and guidance only; carries `eval.coverage`; optional per-phase `model`) → feature milestones (the first one has `gate: "approve"`) → **`eval`** (builds `scripts/eval/**` against the locked fixtures) → `live-eval`, with **`protected.pathFromPhase`** (`eval/fixtures/**` → `eval-spec`, `scripts/eval/**` → `eval`). `checkLoopPolicy` enforces the order and the gate; a legacy single eval milestone with one `protected.fromPhase` is still accepted. `templates/loop-guide.md` §9–10. Tests: `test/loop-init-eval-spec.test.js`, `test/loop-protected-paths.test.js`, `test/loop-init-eval-policy.test.js`.
- **Sealed holdout evaluation (#144)** — `aflt holdout init|seal|score|status <dir>` and a loop `holdout` block (report-only, `select: false`); `readDeny` is checked post-hoc from `calls.jsonl`. Details in the holdout section of *Commands and flags* below; how-to `docs/how-to/holdout-evaluation.md`; example `examples/loops/holdout-improve/`; wizard recipe `holdout-improve-example`.
- **`aflt loop continue --detach` (#138, issue #134)** — starts the continuation through `continueLoopDetached` (as the live view's `c` and the dashboard do), prints the runner pid and log path, and returns. Tests: `test/loop-continue.test.js`, `test/loop-runner-ensure.test.js`.
- **Fixed: `space remove` of an unused space (#136, issue #126)** — a space that holds only what `aflt space create` made (config, the seeded memory repo, stale dashboard markers) is removed without `--force`; sessions, loops, other data or a symlink still refuse, with a message pointing at `aflt space retire` and `--force` (`space.spaceRemoveBlockers`). Tests: `test/named-spaces.test.js`.
- **Fixed: `noRegress` baseline across fix attempts (#137, issue #135)** — the runner pins `phaseState.noRegressBaseline` (last live overall) when a `noRegress` phase starts, so fix attempts cannot compare against scores their own evals appended; an unpinned baseline skips every trailing history row equal to the current score. Tests: `test/loop-no-regress-135.test.js`.
- **Fixed: Tile Quest brief (#141, issue #133)** — drop command, `$PORT` behavior and milestones 0–7 (`m0-init` … `m7-story`) in `retro-rpg-brief.md`. Tests: `test/wizard.test.js`.

The fixes below shipped in 0.1.0 (#148 to #151, #132, #130, #127) and 1.15.15 (#114 to #119):

- **Fixed: loop progress line shows per-phase active time (#151)** — `aflt loop run` stderr progress now labels phase-only active time and loop-cumulative active time separately (`· phase 14m50s · loop 42m41s`); older loop state without per-phase fields is reconstructed from history. Tests: `test/loop-phase-progress-time-151.test.js`.
- **Fixed: loop pause during a phase discards completed run/eval (#148)** — pause, stop, and needs-human requests during an agent step are honored only after the finished run is recorded (`runsUsed`, `lastRun`, `step=eval`) or after eval is scored with pass/fail and `onPass` applied; external pause/stop flags survive runner saves. Resume keeps `step=eval` (or `fix`) when a recorded run or eval is waiting; `prepareResumeFromNeedsHuman` no longer resets those steps when the phase still has a completed run at eval. Tests: `test/loop-pause-resume-148.test.js`.
- **Fixed: loop reload approves prompt files (#149)** — `aflt loop reload` now records `approvedConfig.files` (`{ path, hash }` per loop JSON and every referenced prompt asset: phase `promptFile`s, loop `promptPreambleFile` / `promptFooterFile`, and `@include` targets). `findViolationsDetailed` exempts each file while its content matches the approved hash (legacy single-file `approvedConfig` unchanged). Reload summaries report `prompt text` when resolved prompt bodies change but paths do not; snapshots refresh for non-passed phases on apply. Tests: `test/loop-reload-prompts-149-150.test.js`, updates to `test/loop-config-reload.test.js`.
- **Loops: shared prompts across phases (#150)** — optional loop-level `promptPreamble` / `promptPreambleFile`, `promptFooter` / `promptFooterFile`, and merged loop `acceptance`; prompt files support `@include <path>` (workspace-scoped, cycle-checked). Composed prompts surface in `aflt loop run --dry-run` and `aflt loop status` (`composedPromptPreview`, `promptFingerprint`). Tests: `test/loop-reload-prompts-149-150.test.js`.

- **Fixed: loops detect agent commits before eval/onPass (#132)** — step prompts no longer phrase the acceptance footer as an instruction to commit; first attempts get the same "do not commit" guardrail as fix attempts. The runner stores `phaseRunStartSha` / `runStartSha` / `agentCommitted` when HEAD moves during a phase (`loop status`, dashboard pipeline, making-of), including across eval retries. Local-only agent commits are undone with `git reset --soft` before `onPass: "commit"`; `commitGate` **enforce** fails when an agent commit cannot be undone. `onPass` reports `skipped: true` with `reason: 'agent-committed'` or `reason: 'nothing-to-commit'` instead of a false ok. Tests: `test/loop-agent-commit-132.test.js`.

- **Fixed: live-eval commits eval/history.jsonl (#130)** — `templates/loop-guide.md` and `checkLoopPolicy` now require `"onPass": "commit"` on the live-eval script step when it uses `--write`, so completed loops leave a clean tree and plan-next `done: true` does not end with an uncommitted history line. Tests: `test/loop-init-eval-policy.test.js`.
- **Fixed: the whole zip & delete result is readable (#114)** — the live view's bottom bar cut the after-delete text off at three lines. It now holds one short sentence (`Deleted space <name> (N sessions). Its zip is kept at <zip>.`), and when the delete also removed or kept something outside the space, a notice (`Deleted <name>`) lists each item on its own line under *Also removed:* and *Kept:*, wrapped to the screen, until `esc` closes it (`space-admin.retire` returns `{ message, title, lines }`; `store.submitInput` opens the notice). Tests: `test/space-leftovers.test.js`.
- **Fixed: loop totals in the live view and `aflt usage` agree (#115)** — the live view counted the loop's own steps (`360k tokens · 4 runs`) while `aflt usage` also counted the `aflt loop init` plan-writing runs (509.2K, 6 runs). Loop summaries (`loop.summarizeLoopState`) now carry `planUsage` (`loop.loopPlanUsage`: the usage of the space's `loop-init-<project>` session, engine-reported turns first, as in `loopUsageTotals`). When there is any, the detail pane reads `Limits: … · steps used 360k tokens · 4 runs`, adds `Plan writing: 149k tokens · 2 runs (aflt loop init; not counted in limits)`, and the cost line gives the sum, `509k tokens · 6 runs in all, with plan writing`. Limits and budgets still count steps only. Tests: `test/tui-plan-usage-115.test.js`.
- **Fixed: zip & delete removes Cursor's empty folder for the space (#116)** — `~/.cursor/projects/<…>-spaces-<space>-results` (made when an agent runs in the space's `results/` folder) was left behind with only Cursor's `.workspace-trusted` note in it. `space-leftovers.planLeftovers` now finds Cursor folders whose trust note's `workspacePath` is inside the space (`spaceCursorFolders`): an empty one (only the note, empty folders, or this space's transcripts that the purge removes) is listed under *also removes* and removed after the space (checked again first; `leftovers.cleaned.cursorFoldersRemoved` / `cursorFoldersKept`), and one with other files is listed as kept. Other spaces' folders are never touched. Tests: `test/space-leftovers-cursor-results.test.js`.
- **Fixed: the restore preview counts chats, per engine (#117)** — the preview and result said `Cursor and Copilot chats: 10` for 5 Cursor chats plus their 5 transcripts and no Copilot. `space-restore.engineChatCounts` counts one chat per session and engine (a chat and its transcript are one; lock files are not counted) and names only the engines present: `Cursor chats: 5 will be put back (with their transcripts), 0 left alone.` `aflt space restore` adds a `chats:` line per engine after the `engine:` item line, and `--json` adds `engine.chats` (`[{ engine, label, put, left, transcripts, reasons }]`); existing fields are unchanged. Tests: `test/space-restore-chat-counts.test.js`.
- **Fixed: SPEC.md starts from the brief (#118)** — `aflt init --guidance <brief>` (what the wizard runs) wrote `Replace this line with what you are building.` into SPEC.md. Without `--goal`, *What we are building* is now the brief's first heading and first paragraph, markdown removed and cut at about 300 characters (`project-init.briefSummary`), then `See the brief for the details.` An explicit `--goal` still wins. Tests: `test/project-init-brief-118.test.js`.
- **Fixed: the wizard's project folder no longer depends on the working folder (#119)** — the folder question was prefilled with `<cwd>/<free name>` (for example `/workspace/quick-cli`). It now uses the recipe's `projectsDir` default, `~/aflt-projects/<free name>`, wherever aflt was started, matching the summary; `--set projectsDir=…` still wins, and the working folder is used only when a recipe gives no default. That folder need not exist yet: the folder check accepts it and the executor creates it before the first step. Tests: `test/wizard-start-flow.test.js`, `test/project-name-normalize.test.js`, `test/wizard-executor.test.js`.
- **Fixed: zip & delete removes wizard progress when the project folder is already gone (#127)** — wizard progress files now record `space` when the start flow knows it; `planLeftovers` also matches progress by that field, and for older files without it falls back to a single consistent `--space` in the paired `.log` when the folder no longer exists. Another space's progress is never removed. Tests: `test/space-leftovers.test.js`.

## What's new (1.12.0 to 1.15.13)

Everything below, up to the *2026-12-03* section, has shipped; most of it was listed under *Unreleased* here until the 1.15.13 docs sync. Per-release notes: [CHANGELOG.md](CHANGELOG.md) and [docs/whats-new.md](docs/whats-new.md). Patch releases 1.15.1 to 1.15.13 (2026-12-10 to 2026-12-12) are #75 (live view keys after a start flow), #78 (space memory at `space create`), #80 (#77, pruning of resolved needs-human files), #82 and #84 (`aflt usage`), #89 (`S`), #90 (`AGENTFLEET_HOME` internal), #99 (zip and git prechecks), #102 (wording, #97), #101 (dashboard Usage), #103 (`aflt space restore`), #105 (leftovers and memory commits) and #110 (`R`).

- **Resolved needs-human files are pruned by name (#77)** — the 5 newest `loops/<name>/needs-human.resolved-*.json` files are kept by ordering on the filename timestamp, then the numeric clash suffix (`-2`, `-3`, …; none counts as 1), with mtime only breaking a full name tie; a name clash takes a suffix above every existing one for that timestamp. Tests: `test/loop-needs-human-resolve.test.js`.
- **Live view wording and number formats (#97)** — a finished, failed or stopped loop says `Started 09:08 · ran 1h 20m` and `Cost: …` (`… so far` only while the loop is not over); a pending `plan-next` step reads "not started" and "planning next steps" only while it runs; the Limits line pluralizes ("1 run", "9 runs"); token counts use `lib/usage.js` `formatTokenCount` everywhere with an uppercase `M` (`6.1M tok`, also in `aflt usage` and the dashboard Loops rows); the score after the last passed step is labeled `(eval score 20)` / `Eval score: 20`. Tests: `test/tui-wording-97.test.js`.
- **Zip and unzip and git identity prechecks (#93, #94)** — `S` checks for `zip` and `unzip` before its picker opens, and a recipe that commits checks `user.name` / `user.email` before it starts (start-flow screen `git-identity`); `aflt doctor` has the advisory rows `archive_tools` and `git_identity`. Details under *Start flow* below. Tests: `test/prechecks.test.js`.
- **`aflt space restore` (#96)** — see the *Named spaces* command block and the **Live view: restore a zipped space (#106)** item below. Tests: `test/space-restore.test.js`.

- **Live view: restore a zipped space (#106)** — **R** in `aflt --interactive` (`keymap.js`: `entry('R', 'restore', { type: 'open-restore' })`, always offered) runs `lib/space-restore.js` through three new space-admin methods: `archives()` (zips in the out folder or `~/aflt-archives`, newest first by mtime, max 30, `{ dir, shownDir, items: [{ path, file, size, label }], more }`), `restorePlan(zip, { as, overwrite })` (a dry run; `{ ok, exists, space, blockers, lines, backupDir }`, where `exists` means the only blocker is `space_exists`) and `restore(zip, { as, overwrite })` (`{ ok, space, title, message, lines }`). `tools('restore')` is the same zip/unzip pre-check as `S`, worded for restore. Store overlays: `restore-zips` (picker; the last row opens the `restore-path` input), `restore-exists` (rename / replace / cancel, the safe row first; replace sets `overwrite: true`), `restore-preview` (full pane like `notice`; enter is `restore-confirm`, esc cancels), input purposes `restore-path` and `restore-name` (validated with `validateSpaceName`; a taken name asks again). Nothing is written before `restore-confirm`, which re-runs the real checks; the result is a notice. `lib/space-restore.js` now also returns `backupDir` so the dry run can name where an overwritten space would go. Wording is plain (no jargon; "space" is the product's own word). Tests: `test/interactive-live-space-restore.test.js` (hermetic: temp HOME, picker order set with `utimes`, no clock).

- **Fixed: zip & delete no longer calls Cursor's `-results` folder "empty" (#122)** — `space-leftovers.describeLeftovers` words a removable Cursor folder for a folder inside the space as `Cursor's folder <dir> (it held only Cursor's .workspace-trusted trust marker, apart from this space's own transcripts, which are removed too; it was only for <path>, inside this space)`. The rule for removal is unchanged (`onlyTrustNote`: the trust marker, empty folders, and this space's purged transcripts). Tests: `test/space-leftovers-cursor-results.test.js`.
- **Fixed: the question before zip & delete is laid out like the notice after it (#123)** — `store.retireQuestion(name, z, plan)` builds the `retire-space` input prompt as lines separated by newlines: a lead sentence, `Will remove:` (the space's contents, then `plan.removes`), `Will keep:` (`plan.keeps`, or `your project folders` when there are none, plus the zip), and `Type <name> to delete, or esc to cancel.` The overlay is drawn full-screen (`isFullOverlay`: notices, the restore preview, and this question), with bullet wrapping as for notices. Tests: `test/interactive-live-space-retire.test.js`, `test/space-leftovers.test.js`.
- **Zip & delete leftovers (#95)** — `retireSpace` (so `aflt space retire --apply` and the live view's `S`) plans and applies `lib/space-leftovers.js` `planLeftovers(space, { sessions, fleetRoot, transcriptDirs })` / `applyLeftovers(plan, sessions)`; the result has `leftovers: { projects, wizardProgress, docBotPending, cursorProjectFolders, removes, keeps, cleaned }` and the dry-run `plan` has `wouldAlsoRemove` / `wouldKeep`. Removed with the space: wizard progress files (`<fleet root>/wizard-state/progress-*.json` + `.log`) when their recorded `space` matches, when `projectDir` has a `.agentfleet.json` naming the space (project folders from session cwds and progress files), or (legacy, folder gone) when the `.log` unambiguously shows `--space` for this space (#127); and the space's sessions' entries in `<fleet root>/doc-bot-pending.json` (`pending` only; `batches` stay). Kept and reported: the project folder with its `.agentfleet.json` (never edited or deleted by aflt) and Cursor's `~/.cursor/projects/<slug>` (derived from the space's transcript paths; not zipped, may hold `mcp-auth.json`). `loop-init.applyProjectSpaceIfNeeded` prints one stderr note per folder per process when the `.agentfleet.json` space has no folder (`projectSpaceMissingNotice`; returned as `notice`). `space-admin.plan()` returns `removes` / `keeps`; the question and the result line quote them. Tests: `test/space-leftovers.test.js`.
- **Archive manifest labels and memory repo history (#98)** — `purge.noAgentChatReason(session, home)` (used by `resolveEnginePaths` when `opts.home` is set and the Cursor chat dir is missing) reads `<home>/loops/*/state.json`: a `script` phase, or a `plan-next` phase whose `lastRun.kind` is `plan-next-short-circuit`, turns `missing` into a skipped reason (`no engine chat for this phase type (script)` / `no engine chat: plan-next did not run an agent (…)`); everything else stays `engine chat missing`. `memory.commitOwnedFiles(repo, files, message, { env })` (never throws; explicit pathspec add and commit so other staged files are left alone; `reason: 'git identity not set'` when `prechecks.gitIdentityStatus` fails; `memory.noteUncommittedOnce` prints the one stderr line for that case) is used by `seedMemoryRepo` (first commit, only when it ran `git init`; result `initialCommit`; `createSpace().memory` gains `committed` / `commit`) and by `loop.recordMemoryTransition` (`commitMemoryCheckpoint`: only when the memory repo is inside the fleet home, so a registered external repo is never committed to; result `committed`). Tests: `test/archive-manifest-memory.test.js`.

- **Live view: zip and delete a space (#87)** — `S` in `aflt --interactive` lists every space (loops and sessions counted) and runs one guided flow for the one you pick: a dry-run check with no zip (anything in the way is a plain notice and nothing is written), `archiveSpace`, a dry-run check against that zip, then a question where you type the space's name. Only the exact name runs `retireSpace` with the zip (`apply: true`); `esc` or a wrong name keeps the zip and deletes nothing. The live view never stops processes: a busy session, an active loop, an environment override (checked against the environment as aflt was started), a per-space LaunchAgent or dashboard only blocks, with a sentence saying what to do. No space is special. Before the picker opens, `S` checks that `zip` and `unzip` are installed (`createSpaceAdmin(...).tools()`, from `lib/prechecks.js`; #93) and shows install hints in a notice when not. `lib/interactive/live/space-admin.js` (`createSpaceAdmin`, `explainBlockers`); docs `docs/interactive-tui.md`, `docs/how-to/retire-a-space.md`. Tests: `test/interactive-live-space-retire.test.js`.

- **`AGENTFLEET_HOME` is internal only (#88)** — aflt sets it for child processes (loop runner, workers, MCP server, interactive actions, making-of, service plist) and tests use it for throwaway homes; users pick a space with `--space` or `.agentfleet.json`. Every aflt-side set also sets `AFLT_HOME_INTERNAL=1` (`lib/home-internal.js`: `markInternalHome(env, home)`, `internalHomeEnv(base, home)`, `isUserSetHome`, `userSetHomeWarning(env, { isTTY, argv, force })`, `warnIfUserSetHome`), which propagates to grandchildren. A non-empty value without the marker is user-set: `bin/af.js` `main()` prints a one-time stderr warning on a TTY (judged on `ORIGINAL_PROCESS_ENV`; quiet for `--json` / `--quiet`, `AGENTFLEET_TEST_HERMETIC=1` unless `force`), then marks its own env so children stay quiet; `aflt doctor` adds a warn-only `env/AGENTFLEET_HOME` row (`doctor.homeEnvCheck`); `retireSpace` (`envOverrideBlockers`, options `env` / `originalEnv` unchanged) blocks a user-set value both when it points away and when it points at the space (`variant`), and skips a marker-carrying value. Removed from user docs, `aflt help`'s Environment section and the tutorial (tests assert that). Tests: `test/agentfleet-home-internal.test.js`.
- **No default space (#87, #88)** — the fleet root `~/.agentfleet` is not a space. `aflt usage` labels it `(fleet root)` (alias `root`; a home from outside aflt is `(external home)`); `default`, `(default)` and `(AGENTFLEET_HOME)` remain hidden deprecated `--space` aliases, and a named space always wins its name. `aflt space rehome --from root` (`default` kept as a deprecated alias when no space has that name). `fleet-home-policy`: `isFleetRootHome`, `analyzeMixedFleetRoot` (doctor rows `fleet_root_mixed`, `fleet_home`). The dashboard treats `default` as a plain space name. `space current` / `current` mean only the selection of one CLI call. Tests: `test/agentfleet-home-internal.test.js`.

- **`aflt usage`: model usage across every space (#68)** — `aflt usage [--space S] [--project P] [--since DUR|DATE] [--by project|bot|model] [--json]` (`lib/model-usage.js`: `listUsageHomes`, `parseSince`, `loadUsageConfig` / `resolveClassifierConfig`, `classifyModel`, `collectUsageRecords`, `aggregateUsage`, `buildUsageReport`, `formatUsageText`) reads the fleet root `(fleet root)`, every named space and a home set from outside aflt `(external home)`, read-only (deprecated hidden `--space` aliases for scripts: `default` / `(default)` = fleet root, `(AGENTFLEET_HOME)` = external home; a named space always wins its name). One record per turn not covered by a headless run (`usage.coveredTurnIndexes`); model = `usage.model` || session `model` || `(unrecorded)`. Classes (approximate name heuristic, engine `cursor` only): `cursor-other` `OTHER` (counted in the Cursor Other Models subtotal), `cursor-own` `own`, `cursor-unclassified` `?`; Copilot/OpenCode are `other-backend`, never in that subtotal. Patterns: `DEFAULT_CURSOR_OWN_MODELS` / `DEFAULT_OTHER_MODELS`, fleet `config.json` `usage` `{ cursorOwnModels, otherModels, mode: extend|replace }`. Unknown tokens are `null` / `unknown`, never 0. `main()` does not apply a global `--space` for `usage` (it is a filter, like the live view skipping it). Docs: `docs/reference/model-usage.md`. Tests: `test/model-usage.test.js`.
- **Loops: `waitFor` cross-loop dependencies (#51)** — phase `waitFor: [{ loop }, { loop, phase }, { path, changedSince: "phaseStart"|"loopStart" }]` plus `waitTimeoutSec` (default 86400, `0` = none) is checked before the approval gate and the agent step (`waitForDependencies` in `lib/loop.js`; pure checks in `lib/loop-waitfor.js`). Unmet: the loop stays `running` at step `wait` (`state.waitFor`; `summarizeLoopState.waitFor` with `waitingOn` and per-dependency reasons; pipeline entry status `blocked` with `waitingOn` / `dependsOn`; `plainStatus` kind `waiting-on`, text *waiting on loop-a/publish2*), polls every 5 s (`AFLT_LOOP_WAIT_POLL_SEC`), makes no agent call, uses no attempt or `maxRuns`, and closes the run segment (`maxHours`). Failed or impossible dependency, a wait cycle (`findWaitCycle`) and the timeout go to `needs_human` with a reason; resume gives a fresh limit. Same space only (`space` is rejected). History: `loop.phase.waiting|wait_done|wait_blocked|wait_cycle|wait_timeout`. Tests: `test/loop-waitfor.test.js`.
- **`aflt loop reload` (#46)** — `aflt loop reload <name> [<file>] [--dry-run] [--json]` (`loop.reloadLoopConfig`) applies an operator's edits to a loop config while the loop runs, fails or waits (completed → `aflt loop continue`). File: argument, else state `definitionPath`, else `<cwd>/.agentfleet/loop.json`; `validateFile`, same name, same cwd, `mergeDefinitionForContinue` against the current phases, `budget.maxPhases`. The change summary (`lib/loop-config-reload.js` `summarizeChanges` / `describeChanges`) lists top-level keys, per-phase keys, added phases and `protected.paths` before/after. Live runner: `loops/<name>/reload-request.json` (`{ at, file, fileDefinition, approvedConfig, changes }`), applied by `applyReloadRequestFromDisk(state, name, env)` at the top of each runner step and right before the protected-path guard when `step === 'eval'` (re-enters at eval; the agent step is not re-run); no runner: applied at once. Applying re-hashes the file (`protectedPaths.hashLoopConfig`, ignores budget/model/engine and key order) and drops a changed or missing file as `loop.config.reload_skipped`; otherwise history `loop.config.reloaded`, `state.approvedConfig = { path, hash, at }`, `state.lastReload`, snapshot rewritten. `findViolationsDetailed(cwd, base, patterns, { approvedConfig })` skips exactly that path while its working-tree hash matches (`isApprovedConfigFile`). Refused when `AFLT_LOOP_AGENT` (new: set on every loop engine process in `runSessionPrompt`; stripped by `loop-runner-ensure`) or `AFLT_LOOP` is set. Never starts a runner, makes no commits. `aflt loop status` adds `reloadPending` / `lastReload` (`config reload pending: applies between steps`). Docs: `docs/reference/loop-runner.md`, `docs/tutorial/09-loops.md`. Tests: `test/loop-config-reload.test.js`.
- **`aflt dashboard` serves by default** — no `--serve` needed (still accepted as an alias; LaunchAgent / service / scripts keep it). `--snapshot <file>` and the bare-file form are unchanged; `--capture-completions` and `--run-loops` / `--scheduler-dry-run` conflict only with a snapshot. Startup no longer prints a "no space bound" line. **`aflt space create` writes no `dashboard.port`** (nor does `aflt init` or the dashboard's New space) — one dashboard serves every space via `?space=`; legacy `dashboard.port` and `aflt dashboard --port` still work; `/api/spaces` `configuredPort` is `null` when absent and `port` is `null` when nothing is recorded or live. Tests: `test/dashboard.test.js`, `test/always-use-spaces.test.js`, `test/named-spaces.test.js`, `test/space-ports.test.js`.
- **Failed eval gates are named (#50)** — `loop.evalGateFailures(evalSpec, result, opts)` returns every failed score-contract / `passRegex` gate as `{ gate, kind, reason }` (`gate` is `score`, `minOverall`, `minTiers`, `minTiers.<tier>`, `noRegress` or `passRegex`; `kind` is `no_score_json`, `missing_overall`, `below_min`, `no_tiers`, `missing_tier` (with a `counts.<tier>` hint when the scorer prints counts), `regressed`, `invalid_regex` or `no_match`; reasons note when the scorer said `ok: true`). `evalPassed` wraps it (timeout / exit code first). A failed gate, including a missing tier, keeps retrying up to `maxFixAttempts` (no direct `needs_human`). The runner stores `phaseState.gateFailures` (and `lastEval.gateFailures`; cleared when a new eval starts); fix prompts start with a `Failed gates:` list; the `loop.phase.eval_failed` summary reads `eval gate failed: …` and the final error `gate(s) failed: minTiers.reference (tier missing from eval output)`; `needs-human.json` carries `gateFailures` and its `lastError` begins with `Failed gates: …`. `summarizeLoopState` adds `gateFailures` for the current phase and pipeline entries carry their own (`aflt loop status` prints `failed gates:`, also while running; `--json`, `/api/loops` and the Loops tab show them). Tests: `test/loop-eval-gate-failures.test.js`.

- **Dashboard: every loop phase in History / Graph; restarts fold (#48)** — `loop.loopPhaseSummaries(state)` (from `buildPhasePipeline`, `noAgent` = `type: "script"`) rides on `collectLoopRootActivity` as `phases`; `aggregateDashboard` puts them on the loop root view as `loopPhases` (state from `display-state.deriveLoopPhaseDisplayState`) and links command-only ones (`kind: "loop-phase"`, node id `loop-phase:<rootId>:<phaseId>`). `buildHistoryTree` orders a root's children by phase (`kind: "loop-phase"` step nodes, prompt-phase sessions unchanged, then other children, then earlier runs; `phaseOrder` keeps that order client-side); `layoutGraph` / browser Graph draw step nodes as dashed squares (`kind: "phase"`). Earlier roots of the same loop get `previousRun`, `runLabel: "previous run (stopped)"`, view `parent` = current root (`registryParent` keeps the registry value), Completed state. Tests: `test/dashboard-loop-command-phases.test.js`.
- **Loop eval, needs-human and protected-path fixes (#45, #47, #46)** — score JSON is the last complete object with `overall` / `tiers` / `score` in stdout (then stderr), any depth; with an eval contract and no score JSON, `lastError` says `eval output contained no parseable score JSON (…)` (`loop.findLastJsonObject`, `loop.evalNoScoreJsonMessage`). Leaving `needs_human` (resume / retry / continue / stop) renames `loops/<name>/needs-human.json` to `needs-human.resolved-<ts>.json` with `resolvedAt` / `resolvedStatus` / `resolvedBy` (`loop.resolveNeedsHumanFile`, newest 5 kept); `aflt loop status` flags a leftover file (`staleNeedsHuman`). `protected.paths` supports `!pattern` (in order, last match wins), never protects `eval/history.jsonl` unless listed exactly (`protected-paths.DEFAULT_EXCLUDES`), and violation messages name the matched pattern. Tests: `test/loop-eval-json-parse.test.js`, `test/loop-needs-human-resolve.test.js`, `test/loop-protected-exclusions.test.js`.

- **Loop tokens: one count, live Cursor calls, last output** — `loop.loopUsageTotals(state, { home, env })` (alias `loopUsageForDisplay`) is the only loop token/turn total: `summarizeLoopState` (so `statusReport`, `statusReportForHome`, `aflt loop status [--json]`, dashboard `/api/loops`, the live view) and `budgetSnapshot` (`tokensUsed`) use it, always reading the loop's own home. Per session it buckets turns with `usage.summarizeSessionUsage(turns, { only: 'reported'|'estimated' })`; reported turns win, estimated-only sessions add `estimatedTurnsNotCounted`; `accuracy: 'estimated'` only when nothing was reported. `lib/turns.js` writes (`appendTurn`, the turns index, patches, `sync*Session`, usage rebuild) honor `opts.home` / `opts.env` (they used to write into the process home, which is how a viewer on the fleet root got `~712 tok · estimated` for a loop). Cursor loop steps stream: `making-of.createCursorStreamRecorder` appends complete stream-json lines to `runs/<id>/engine/cursor-<chat>-<start>.stream.jsonl` (same path `saveCursorStream` overwrites at the end) and rebuilds `calls.jsonl` at most every `LIVE_CALLS_INTERVAL_MS` (5 s; first write immediate; `now` / `intervalMs` injectable). `activity.json` keeps `runStartedAt` and `lastOutputAt`; `loop.lastOutputOf(state, opts)` → `{ at, source: 'output'|'start', phaseId, sessionId, calls, quietAfterMs }` (running `run`/`fix` steps only) and `summarizeLoopState` adds `lastOutput` with `text` from `loop-status-words.lastOutputWords` (`last output 2 min ago`, `no output yet · started 3 min ago`, `no output for 12 min` at `QUIET_AFTER_MS` = 10 min; never "stopped"). Shown in the live view detail (store option `now` → `ctx.nowMs`), the dashboard row and *Now* tile (`formatLoopLastOutput`), the making-of running step (`phase.live`, `run.live`) and `aflt loop status` text (`now:` and `tokens:` lines). `aflt run` still uses Cursor `json` output. Tests: `test/loop-tokens-live.test.js`.

- **Live view polish** — `n` hands the terminal to the start flow and back without the process exiting (`lib/interactive/live/terminal-handoff.js` `holdTerminal`: stdin referenced and resumed plus one idle timer while the prompts run; `release()` resumes stdin instead of pausing it, which restarts a TTY handle a clack spinner's readline `close()` stopped, so keys reach the remounted view (#74, `test/interactive-live-handoff-pty.test.js`); the live view always remounts, `live.run({ deps })` is the test seam). `?` is a scrollable key reference grouped by area plus a status-word legend, generated from the key table (`keymap.js` `helpSections`; entries carry `area`, `help`, `priority`). Status text wraps to the available width (list pane grows to about 55%, detail and flash lines wrap; only a too-narrow terminal cuts, with `…`). The model list is named honestly (`engine-models` `describeModelList`: live list from Cursor / saved Cursor list (refreshed daily) / built-in list (couldn't ask Cursor for its models) / known Copilot models), also in the start flow's model question. Footer hints have priorities (`M`, `L`, `!`, `l` drop first; `P projects` and `d dashboard` stay at 100 columns; `?` and `q` always stay). Tests: `test/interactive-live-handoff.test.js`, `test/interactive-live-polish.test.js`.

- **Start flow asks engine, model, then project folder; names stay identical** — `aflt wizard` (and `n` in the live view) asks exactly three questions after the recipe, each its own step with `Esc` = back: *Which agent should do the work?* (Cursor or Copilot, default Cursor; an engine that is not installed is listed with *not installed here*), *Which model?* (the chosen engine's list; a new engine resets the model to `auto`; the old *Use … instead* row is gone), and *Project folder* (text prefilled `<cwd>/<first free name>`, validated inline: the parent must exist). Free means no folder `<cwd>/<name>`, no named space `<name>` and no loop `<name>` in it (`lib/interactive/wizard/names.js`, `base`, `base-2`, `base-3`…; a setup of the same recipe that stopped part way keeps its name so it is picked up). Values from `--set` (`engine`, `model`, `project`, `projectsDir`) are not asked. Everything else stays a default on the summary. One shared normalizer `util.normalizeProjectName` (lowercase letters, digits and single dashes, at most 48 characters; idempotent) is used for the folder, the space and the loop: the wizard's folder input and `project` variable (a note says when it changed the name), `aflt init` and `aflt loop init` (`loop-init.js` `slugName` no longer keeps dots; the drafter is told the exact loop name), so `retro-rpg-tui-grok-4.7` gives folder, space and loop `retro-rpg-tui-grok-4-7`. Existing spaces and loops keep their names (`validateSpaceName` still accepts dots). The "already exists" question also fires for a name used by a space or loop when the folder is missing, and *Start a new one as …* counts up from the next free name. Keypress count is 6 for `quick-example` (test bound 7). Tests: `test/wizard-start-flow.test.js`, `test/project-name-normalize.test.js`, `test/wizard-executor.test.js`.

- **One live view for every project; `AFLT_SPACE` removed (breaking)** — `aflt --interactive` reads every named space under `~/.agentfleet/spaces/` in its collector worker (`lib/interactive/live/spaces-snapshot.js`, one `fleet-snapshot.collectStateForHome` per space; empty spaces skipped after a few stats; a quiet unchanged space reuses its last reading for up to 30 s). Every loop and session row carries `{ space, home }`: status, runner lock liveness, diagnosis, detail, log tail, making-of / dashboard links (`?space=`) and every action (approve, pause, resume, stop, retry, limits, model, continue, `f`, and session open / resume / stop / send via `lib/interactive/session-worker.js`) use that home. Row keys are `loop:<space>/<name>`, `phase:<space>/<name>:<id>`, `session:<space>/<id>`; the list was grouped *Loops · <space>* / *Other sessions · <space>* (since #147 it is one header row per space with its loops and chats nested under it). `--select` takes `loop` or `space/loop`; a global `--space` is ignored (never validated). `P` shows one project or all in place (no reopen); a wizard handoff selects the new loop in the same live view; a one-off task (`n`) runs as a detached `aflt --space S run …` in the shown project, else the cwd project. **`AFLT_SPACE` is gone**: `util.applySpaceSelection` never reads or writes it; only global `--space` or a project `.agentfleet.json` `space` selects a space; children get an explicit `--space` (wizard steps, `ensureLoopRunner` argv, the LaunchAgent program arguments, loop-verify and tile-dungeon runs). A leftover `AFLT_SPACE` prints `note: AFLT_SPACE is no longer used…` on a terminal (not under `--json`). `lib/interactive/resume-worker.js` / `supervise-child.js` are replaced by `session-worker.js`. Tests: `test/interactive-spaces.test.js`, `test/interactive-live.test.js`, `test/named-spaces.test.js`, `test/loop-runner-ensure.test.js`, `test/wizard-executor.test.js`.
- **Dashboard Usage view (#85)** — a **Usage** button next to History / Graph / Loops (`?view=usage` or `#usage` opens it) shows the data of `aflt usage` across every space, read-only. `GET /api/usage` (`lib/dashboard-usage.js`) calls `model-usage.buildUsageReport`, so the CLI and the dashboard share one aggregation, classification (`OTHER` / `own` / `?` / copilot / opencode, Cursor Other Models subtotal), slug/display-name merge and unknown-token rules (`unknown` is `null`, never 0; `~` estimates; `+` partial sums). Query names: `usageSpace` (not `space`: `?space=` selects the dashboard's viewed space and never filters usage), `project`, `since` (`30m` / `12h` / `7d` / `2w`, a date or an ISO time), `by=project|bot|model`; `html=1` adds a server-rendered, escaped fragment that the page injects (so the columns, markers and subtotals are the CLI's, not a second implementation). Every stats object carries `display` (`model-usage.formatTokens` / `formatDuration` strings), the body has `choices` (spaces, projects) for the filter menus, strings go through `memory.redactSensitive` and `home` paths are dropped. A bad `by` / `since` / unknown `usageSpace` is `400` (an unknown space lists the known ones), a non-GET is `405`. Reports are cached per query (`createUsageCache`): reused for 2 s with no file check, then while the stat fingerprint of every home's `sessions.json` / `config.json` and each run's `turns.jsonl` is unchanged, at most 60 s. The page polls every 15 s while Usage is open; offline `--snapshot` pages hide the button (no server). It does not change how usage is recorded or predict Cursor's quota. Docs `docs/reference/model-usage.md`, `docs/tutorial/03-dashboard.md`. Tests: `test/dashboard-usage.test.js` (fixture `test/_usage-fleet.js`).
- **Dashboard is only a viewer (PR 8)** — `aflt dashboard --serve` no longer starts or restarts loops. Loops run on their own (`aflt loop start` starts a background runner; `ensureLoopRunner`). The old in-process loop starter (`lib/loop-scheduler.js`, `lib/scheduler-lease.js`, `scheduler.lease`) is off by default and kept for one release behind the deprecated `aflt dashboard --serve --run-loops [--scheduler-dry-run]` (prints a deprecation notice; `--scheduler-dry-run` implies it). Loop action POSTs (`/api/loops/:name/approve|resume|retry|budget` with `resume`, and `/api/loops/start`) call the loop library and then `ensureLoopRunner` for the viewed space, returning a `runner` field (`started` / `alreadyRunning` / `skipped` / `error`); pause and stop only record the request. New `POST /api/loops/:name/model` (`{ model, engine?, phaseId?, noCheck? }` → `setLoopModel`; a rejected id is `400` with `suggestion`). `/api/spaces`, `/api/state` `dashboard`, write `viewWrite` metadata and the space picker carry no loop-starter fields any more (`scheduler`, `schedulerDryRun`, `schedulerHere`, `schedulerStatus`, `schedulerNotice` are gone; `/api/loops` keeps `scheduler` only under `--run-loops`). `collectState` and the history/aggregate read model moved to `lib/fleet-snapshot.js` (dashboard re-exports them); `focusHerdrSession` moved to `lib/herdr.js`; `lib/interactive/` no longer loads `lib/dashboard.js`. The loop root renders as a group (`group: "loop"`, `phaseCount`): it shows working or waiting when one of its steps does, keeps finished / failed, and is never working without a live runner or step. `lib/dashboard-ensure.js` is deleted (old recipes' `ensure-dashboard` steps are still skipped). No lib/loop*.js file requires a dashboard module. Known gap: nothing restarts a crashed runner on its own; `f` in `aflt --interactive` restarts it. Tests: `test/dashboard-viewer.test.js`, `test/dashboard-no-default-space.test.js`, `test/dashboard-space-switcher.test.js`.
- **Live view (PR 7)** — `aflt --interactive` is now an Ink live view (`lib/interactive/live/`; optional `ink` 6 + `react` 19 via `await import('ink')` and `React.createElement`, install hint `npm i ink react`; neo-blessed and its `ui.js` / `keys.js` / `blessed-load.js` are gone). Loops with their steps, then other sessions; detail pane; a footer built from the same table as the key handler (`keymap.js` `keysFor` / `resolveKey`), so a key that is not shown does nothing. Alerts are `!` badges plus an *N needs you* count (`!` jumps). Loop keys call the loop library then `ensureLoopRunner` (`live/loop-actions.js`); `c` continue uses new `continueLoopDetached` (`lib/loop-runner-ensure.js`, launches `aflt loop continue <name>`); `f` maps `diagnoseLoop` next steps; `d` opens the dashboard (since #60 it is always listed and starts the shared dashboard when none serves); `n` unmounts Ink, runs the clack start flow, then remounts. `--select NAME`, `--view loops|alerts` pick the first selection. The collector worker adds `phases` / `historyTail` / `currentEval` per loop (`live/snapshot.js`). Frame script: `scripts/aflti-live-snapshot.js`. Docs: `docs/interactive-tui.md`. Tests: `test/interactive-live.test.js` (frame snapshot `test/fixtures/aflti-live-frame.txt`, `UPDATE_SNAPSHOTS=1` to refresh; ink-testing-library renders at 100 columns).

- **Start flow (`aflt wizard [recipe]` on a TTY)** — optional `@clack/prompts` (loader `lib/interactive/clack-load.js`, install hint when missing). Asks the recipe (skipped when given), then three questions in order: the engine (Cursor or Copilot; a missing install is listed and marked), the model listed from that engine (loose filter, typed ids checked with `checkModel`, "did you mean" on rejection, never swapped; a new engine resets the model to `auto`), and the project folder (text, prefilled `<cwd>/<first free name>`; Esc goes back one question), then a plain summary with Start / Change a setting… / Cancel; Start runs the steps headless (`lib/interactive/wizard/executor.js`: edit-file seeds only, review-gate checks run automatically with a retry/skip/stop prompt, ensure-dashboard skipped, the run choice becomes `aflt loop start`, `--dry-run` previews dropped) and opens `aflt --interactive --view loops --select <loop>`. Pure flow in `wizard/start-flow.js` (clack injected by `wizard/start.js`); `scripts/aflti-keypress-count.js` counts 6 keys for recipe + engine + model + folder + Start (test bound 7). Saved progress (`wizard-state/progress-<recipe>-<folder hash>.json`, machine level) keeps step results and input fingerprints only: reruns continue from the failed step, never repeat a finished step, and always use the current answers. `aflt loop init` is idempotent (same answers + existing loop file → `skipped`; redrafts reuse the `loop-init-<name>` session). The `aflt --interactive` Wizard tab and the step-list wizard modules are removed; `n` / `w` / `4` start the new flow (loop or one-off task); new `--select NAME`. Non-TTY `--list` / `--print` / `--dry-run` / `--set` unchanged. **Git identity precheck (#94):** a recipe that commits (`start-flow.recipeCommits`) gets `facts.gitIdentity` from `executor.gatherFacts` (`prechecks.gitIdentityStatus`, run from the project folder or its nearest existing parent; honors `GIT_AUTHOR_*` / `GIT_COMMITTER_*` / `EMAIL`), and `withFacts` moves the summary to the `git-identity` screen when `user.name` or `user.email` is missing: a message with the exact `git config` commands and *I set it, check again* (re-gathers facts) / *Change a setting…* / *Cancel*. aflt never sets the identity; `aflt doctor` has the advisory `git_identity` row (and `archive_tools` for `zip` / `unzip`). Tests: `test/wizard-start-flow.test.js`, `test/wizard-executor.test.js`, `test/loop-init-idempotent.test.js`, `test/prechecks.test.js`.

- **Recipes (PR 6)** — built-in recipes give each step a plain `progress` label, set `"ask": true` on `model` only, give a default model only, write `"unlimited"` budgets, and end with a plain `aflt loop start .agentfleet/loop.json` step (no `ensure-dashboard`, no run choice, no `--dry-run` previews). New optional fields: recipe `hint`, variable `ask` / `advanced` (off the summary screen, still under *Change a setting…*), step `progress`; `review-gate` needs `checks` (or an older `checklist`). Step ids are plain (`copy-brief`, `save-ai-settings`, `apply-loop-settings`, `check-plan`, `check-loop-file`, `start-loop`). Older recipes still run: `ensure-dashboard` skipped, run choice → `aflt loop start` (also a foreground-only `aflt loop run <file>` option). Keep recipe titles, labels and progress free of loop.json field names. Docs: `docs/wizard-recipes.md`. Tests: `test/wizard-recipes.test.js`.

- **Engine models** — model ids come from the engine, never from recipes (`lib/engine-models.js`: `listModels`, `checkModel`, `checkModelSync`, `normalizeLoose`, `friendlyNameFor`). Cursor: `cursor-agent models` (fallback `--list-models`, 8 s timeout); OpenCode: `opencode models`; both saved for 24 h in `<fleet root>/cache/models-<engine>.json`. Copilot: known ids plus a `copilot --model <id> -p ping` probe at save time. `aflt loop model <name> [<id>] [--engine E] [--phase ID] [--no-check] [--json]` (`setLoopModel` → `updateLoopModel`) checks the id, updates every definition copy, and applies from the next phase (a running loop reads `loops/<name>/model-request.json` before its next phase). `aflt models [--engine E] [--refresh] [--json]` lists ids. `loop init --model` and `wizard --set model=` check first (`--no-check`; `AFLT_NO_MODEL_CHECK=1`). A run-time fallback to Auto is a `model-fallback` warning in `aflt loop status`. Recipe `models` maps are gone (old ones load but never gate); wizard validation uses the engine from current values. In test runs no engine is started unless `spawn` is injected. Tests: `test/engine-models.test.js`, `test/loop-model.test.js`, `test/wizard-models.test.js`.

- **Quiet, structured warnings** — new `lib/warnings.js`: warnings are `{ code, message, hint?, field? }` objects (they still read as their message when used as text). `loop.validateFile`, `loop.startFromFile`, and `loop-init` `initLoop` / `checkLoopPolicy` return them and never print (`startFromFile` no longer writes `WARNING:` to stderr; `quiet` is accepted everywhere and silences `initLoop`'s progress log). The CLI prints each distinct warning once per command (`printWarnings`, with its hint on the next line); `--json` output carries the objects. The budget warnings come from one place (`budgetWarnings`), shared by loop validation and `loop init`'s checks: an omitted or explicit `"unlimited"` `budget.maxPhases` no longer warns (opt back in with `validateFile(..., { warnUnlimitedPhases: true })`). Built-in wizard recipes write `"unlimited"` for budget caps (patch type `numberOrUnlimited`) instead of deleting the field, and the `phaseCount` review check accepts `m0-init` style ids. Tests: `test/loop-warnings.test.js`.

- **aflt starts its own loop runners** — new `lib/loop-runner-ensure.js` `ensureLoopRunner(name, { home, spawn })`: a live `runner.lock` pid (or a runner spawned in the last two minutes that has not taken the lock yet) means nothing happens; otherwise it starts a detached `aflt loop resume <name>` logging to `<home>/logs/loop-<name>.log`. `aflt loop start` registers then launches it and prints one line (`Loop X is running in the background. Watch it: aflt --interactive` / `is already running`); `loop approve`, `loop retry` (now returns at once instead of waiting), `loop budget --resume`, and new `loop resume --detach` use the same helper; `--no-run` records the signal only. `loop start` is idempotent: a loop already registered and queued/running/waiting is left untouched (no second registration, no repeated warnings, no new sessions). The runner never calls a dashboard; PR 8 turned the dashboard loop starter off. `lib/loop-space-runner.js` is now a thin shim. Under `AGENTFLEET_TEST_HERMETIC=1` the default spawn refuses to start a real runner. Tests: `test/loop-runner-ensure.test.js`.

- **Loop failure diagnosis + recovery** — `lib/loop-diagnose.js` maps status → `{ kind, severity, reason, details, nextSteps }` (CLI with `--space` + optional dashboard action). Surfaces in `aflt loop status`, run/resume failures, and Loops detail banner. `aflt loop budget <name> [--max-tokens|--max-runs|--max-hours N|unlimited] [--resume]` updates every known definition copy (`updateLoopBudget`); `aflt loop retry <name> [--phase id]` resets a failed phase. Dashboard `POST /api/loops/:name/budget|retry` (action token, `?space=`). Cases: budget exceeded, dead runner, approval gate (space notify-off hint), phase failed. Tests: `test/loop-diagnose.test.js`.
- **`aflt loop continue`** — append phases (or revise goal/acceptance) on a **completed** loop without `--fresh` / a new name. Reloads the definition file (or stored `definitionPath`); keeps passed phases + planned improve rounds; appends new phase ids; re-runs `acceptanceEval` at the end. `maxRuns` / `maxHours` / `maxTokens` are per continuation (`state.budgetBaseline`); `maxPhases` still counts total phases. Nothing-to-do (no pending phases and unchanged goal/acceptance) refuses without mutating. `loop run` on a completed loop no longer writes new file phases into state (hints at `continue`); `loop start` on completed refuses unless `--fresh` (dashboard `POST /api/loops/start` and Loops **Start** show the error). `loop continue` / `run` / `resume` exit `3` for approval gates and `needs_human` via `loopCommandExitCode`. Loops card / `loop status` show continuation count; completed loops disable dashboard Resume (use `continue` or `--fresh`). Tests: `test/loop-continue.test.js`, `test/loop-m3.test.js`.
- **Per-phase loop `acceptance`** — optional phase `acceptance` / `acceptanceCriteria` (must match when both set; max 4000) is validated in `normalizePhase`, appended to run/fix/plan-next prompts as definition of done (eval + onPass must succeed), and shown in status / validate / dry-run / Loops cards. Plan-next schema documents the field. Guide §2; tests: `test/loop-phase-acceptance.test.js`.
- **Optional per-phase loop `title`** — short human label (max 200); omitted when absent; shown as `id · title` in `aflt loop status` and Loops UI. Plan-next schema + kickoff briefs; tests: `test/loop-phase-title.test.js`.
- **Dashboard history / usage / spaces (stress-test)** — mid-run estimated Cursor-transcript turns are left out of loop/project token totals until reported usage arrives; the Loops “stored rollup … double-count fix” note only appears for pre-fix state (no `usageRollupVersion`); History drops cursor-transcript twins of headless-run turns (including reused multi-run sessions like plan-next: run-window + prompt-prefix match) and strips `<timestamp>` / `<user_query>` wrappers from displayed prompts; status-note times use the filename’s America/New_York stamp (else `At:` / mtime); `/api/spaces` reports the live serve port / pid / `dashboardUrl` / `dashboardLive` (keeps `configuredPort`). Tests: `test/dashboard-history-usage-spaces.test.js`.
- **Loop stress-test correctness** — failed `onPass` commit/merge/push no longer marks the phase PASSED (history `loop.phase.onpass_failed`; escalation → `needs_human` when configured); loop-root master displayState follows loop status (running → Working); terminal `statusReport` clears `phaseId`/`step`/`attempt` (keeps `lastPhaseId`) and falls back to `usage.models` for Model; Loops Resume is disabled for completed loops; fix prompts include the no-kill rule (stripped from teasers); `loop run` prints one stderr progress line per phase with per-phase and loop-cumulative active time (suppressed with `--json`). Tests: `test/loop-stress-fixes.test.js`, `test/loop-phase-progress-time-151.test.js`, `test/dashboard-loop-stop.test.js`.
- **Shared task list and handoffs** — `aflt task add|list|show|update|claim|done` (and MCP task tools when messaging is enabled) fold append-only `$AGENTFLEET_HOME/tasks/<scope>.jsonl` under a per-scope lock for claims, updates, and message-driven events. Message types add `handoff`, `status`, `review_request`, and `done`. `handoff --task`, `done --task`, and `task update` with `status: done` or a new `owner` enforce sender rules (`NOT_ALLOWED` when the sender is not owner, creator, or the owner's team master; human CLI without `--as` is allowed; `task update` may self-claim via `--owner` on an unowned task). CLI write commands require messaging when an acting session is set, like MCP. Tests: `test/tasks.test.js`.
- **Loop coordination** — `blocked` from a loop's own agents sets `needs_human` (runner exit `3`) and notify `message.blocked`; outside senders deliver but do not stop the loop (`skipped: sender-not-in-loop`). Plan-next/revise digests quote inbox/tasks in an untrusted-text block and mark only the first 20 unread messages read when `coordination` is on (definition, `config.json` `loop.coordination`, or `AFLT_LOOP_COORDINATION=1`; default off). Stale `needs-human-request.json` from a prior runner is ignored. Tests: `test/loop-coordination.test.js`.
- **Memory mirror** — opt-in `aflt memory sync` copy of message/task logs into `<project>/_aflt/messages/` and `tasks/` (markdown + JSONL, redacted, collected once per sync). On with `memory.mirrorCoordination: true` or `AFLT_MEMORY_MIRROR=1`; `AFLT_MEMORY_MIRROR=0` forces off. Tests: `test/memory-coordination.test.js`.

## What's new (2026-12-03)

- **Wake dispatcher** — `aflt msg dispatch` (one-shot, exit `1` on launch failure; `--watch` reloads sessions each pass) resumes unread `delivery: "wake"` messages headless with a digest (untrusted message block; context only). Held does not start a resume. Skips live headless `runPid`, archived/messaging-off on reload, and `kind: "loop"` containers; interactive sessions without `runPid` can still be resumed (second engine risk). Any messaging-enabled session can post a wake; stored `allowAll` applies unless `--no-allow-all`. `--dry-run --watch` is one pass unless `--passes`. Tests: `test/dispatch.test.js`, `test/messages.test.js`.
- **Pre-approved sessions (`allowAll`)** — `--allow-all` (alias `--yolo`) / `--no-allow-all` on `new` / `add` / `run` / `spawn` / `master` / `resume` persists on the session; Copilot gets `--allow-all`, Cursor gets `--force` on every later launch. Workers inherit the parent's explicit boolean. Space default: `config.json` `allowAll` or `AFLT_ALLOW_ALL`. Tests: `test/permissions.test.js`.
- **Loop approval gate UX** — stopped at `gate: "approve"`, `loop run` / `resume` print a WAITING FOR APPROVAL banner and exit `3`; `loop status` prints the same banner; dashboard and Herdr surface it. Tests: `test/loop-gate-cost.test.js`, `test/herdr-af-sessions-space.test.js`.
- **Live headless resume guard** — do not `aflt resume` while a headless run still has a live `runPid`; Herdr panel and dashboard skip or notify. Tests: `test/loop-container.test.js`, `test/herdr-af-sessions-space.test.js`.
- **Loop root is a container** — `loop-<name>` has no engine chat (`kind: "loop"`); `resume` / `run` / `send` refuse with `aflt loop status` / `making-of`. Tests: `test/loop-container.test.js`.
- **`aflt guide`** — `aflt guide [<name>]` lists and prints shipped guides; `--help` / `-h` per subcommand. Tests: `test/guides.test.js`.

## What's new (2026-12-02)

- **Messaging delivery, roles, and channels** — each message stores `delivery` `held` (default; today's poll-only FYI) or `wake` (recorded request that the recipient should be resumed; nothing resumes a chat in this milestone). Old JSONL lines without the field read as `held`. `aflt inbox --unread --delivery wake` and MCP `read_inbox` (`delivery`, rows include `delivery`) are the poll a future dispatcher will use; `messages.listPendingWakes` returns queued wakes and does not resume anyone. `agentRole` is a coordination label (`aflt msg role`, or `msg enable --role`) separate from orchestration `role`, shown by MCP `list_team`, `aflt msg team`, and `ls` / `children --json`. Named channels (`aflt msg channel join|leave|ls`, send `channel:<name>` or `#<name>`) use explicit membership on `session.channels` and `messages/ch__<name>.jsonl` (same lock, rate limit, and thread limit). `inbox --mark-read` / `--mark-complete` from a plain shell with no actor exits 1 (`--as <session>` or `AGENTFLEET_SESSION`) instead of no-op'ing. Tests: `test/messages.test.js`, `test/mcp.test.js`.

## What's new (2026-11-30)

- **Always use named spaces (breaking)** — `~/.agentfleet` is the fleet root (holds `spaces/`), not a selectable space; global `--no-space` is removed. `aflt init` always creates a project space (`--isolated` still errors/warns on shared fleet-root memory when applicable). `aflt new`, `aflt run`, `aflt loop init`, and `aflt loop run` refuse the fleet root unless `--space` or project `.agentfleet.json` `space`. `aflt service install` requires a named space; `aflt dashboard --serve` starts with **no space bound** (UI picker / `?space=`; `--space` / project space preselect only); `dashboard --snapshot` stays read-only. Hermetic suites: explicit `AGENTFLEET_HOME` under `AGENTFLEET_TEST_HERMETIC=1` or a named space. `aflt doctor` warns on a mixed fleet root; `--strict` fails (`lib/fleet-home-policy.js`, `test/always-use-spaces.test.js`).
- **Dashboard no-default-space + cross-space scheduling** — one `aflt dashboard --serve` process does not bind to a startup space; choose via **Space** dropdown / `?space=` (APIs without a space return `needsSpace` + the list). It discovers named spaces and keeps a per-space loop scheduler under `scheduler.lease` (pid+host; skips spaces another live dashboard already owns, including legacy per-space dashboards that only have a live `dashboard-serve.json`). New serves record `multiSpace: true`. `--scheduler-dry-run` / `AFLT_SCHEDULER_DRY_RUN=1` attaches leases and reports would-resume without starting loops. Dead same-host `runner.lock` pids stall with `reason: runner-dead`; auto-resume only when last activity is recent (default 2h). (Since PR 8 the loop starter only runs with the deprecated `--run-loops`; `ensure-dashboard` is skipped.) Tests: `test/dashboard-no-default-space.test.js`, `test/dashboard-space-switcher.test.js`.
- **`aflt space rehome`** — `aflt space rehome --from default --group project|cwd|loop --to NAME [--dry-run]` (now `--from root`; `default` stays as a deprecated alias when no space has that name; with `--project` / `--cwd` / `--loop`) copies matching registry rows, `runs/<id>/`, `loops/<name>/`, and related `messages/` logs into a named space (creates it when missing), verifies copies, then deletes from the source; session `cwd` values are unchanged. Skips missing or test-temp cwds; refuses destination id collisions; warns on live Herdr/runner.lock. Manifest under `<from>/rehome/` + `aflt space rehome --undo MANIFEST`. Tests: `test/space-rehome.test.js`.
- **Loop fleet home in tests + scheduler stale cwd** — loop APIs resolve `$AGENTFLEET_HOME` from `opts.env` (and `runLoop` async context) so gate/approve helpers do not write into a live fleet root. The test bootstrap sets a throwaway `AGENTFLEET_HOME` when unset. The dashboard scheduler marks loops with missing/refused cwd as `failed` (`loop.scheduler.blocked`, `active: false`) instead of retrying every poll. Loops list shows runner lock, cwd missing, and `lastError`; stale `pending` without a live lock is not styled as running. Tests: `test/loop-hermetic-home.test.js`.
- **Messaging fixes** — master direct sends to non-team sessions use DM logs; `inbox --mark-read` / MCP `read_inbox` keep `completed` in returned rows; `aflt msg --dry-run` does not create `messages/` or team locks. Tests: `test/messages.test.js`, `test/mcp.test.js`.

## What's new (2026-11-27)

- **Live-eval ordering** — `loop init` `checkLoopPolicy` and repair prompts require `live-eval` immediately after the eval milestone, with the approval gate on the next phase (live baseline visible at the gate). Tests: `test/loop-init-eval-policy.test.js`, `test/loop-init.test.js`.
- **`aflt init --isolated` + `AGENTFLEET_HOME`** — overrides to the project space home with a clear warning instead of failing `fleet-home-override`. Tests: `test/project-init.test.js`.
- **Docs-only loop policy** — `loop init` policy gates after `live-eval` (or the eval milestone when there is no live-eval) when `eval.coverage` is present; enforces `protected.fromPhase`, live-eval contract fields, `"onPass": "commit"` when live-eval uses `--write` (#130), and stricter update-chain counting. `loop run` / `status` / `resume` / `approve` / `start` apply `.agentfleet.json` space. Optional `budget.maxTokens`. Examples: `examples/guidance/`. Tests: `test/loop-init-eval-policy.test.js`, `test/eval-update-chains.test.js`, `test/loop-budget-max-tokens.test.js`, `test/loop-project-space.test.js`.

## What's new (2026-11-26)

- **Eval fixture tier coverage** — `eval.coverage` on phase checks (`tiers`, `minCasesPerTier` default 3, optional `command`, `minUpdateChains`, `fixture`) fails the eval milestone with fix attempts when probes per tier are thin, before protected paths lock. Plan-next and protected-path failure text tells planners not to edit fixtures. Guide: `templates/loop-guide.md` §9; tests: `test/eval-tier-coverage.test.js`.
- **`aflt init --guidance FILE`** — copies a human eval brief into `docs/guidance/` and links it from SPEC.md. `aflt loop init` reads `docs/guidance/*.md` and tells the drafter to elaborate it (overrides loop-guide defaults). **Eval contract:** `eval.minOverall` / `minTiers` / `noRegress`, `eval.coverage`, `protected.fromPhase`, gate baseline after approval, plan-next `targetOverall` short-circuit, script `eval.infraRetries`. Guide: `templates/loop-guide.md` §9–10; tests: `test/eval-contract-guidance.test.js`.

## What's new (2026-11-24)

- **`aflt making-of <loop> [--out file.html] [--data file.json] [--serve [--port 8797]] [--build-url URL] [--build-label TEXT] [--seed PATH[,PATH]] [--repo DIR] [--no-diffs] [--with-files] [--json]`** — self-contained page per loop: every AI call in order (prompt, reply, reasoning, tool calls + results, tokens, Copilot credits / $ as recorded), every commit in the loop's repo with phase, files and diff, seed files, files per phase, eval outputs. Commits are limited to the loop's `baseSha..HEAD` plus 20 earlier ones. Session `/making-of/session/<id>` uses `baseSha` recorded at session start (no pre-session context) or the session activity time window when missing. AI workers that a `script` phase starts with `aflt spawn` are included: the runner sets `AFLT_LOOP` / `AFLT_LOOP_PHASE` / `AFLT_LOOP_ROOT`, and spawn tags the session `loop-worker`. Default output `$AGENTFLEET_HOME/loops/<loop>/making-of.html`; `aflt dashboard --serve` also serves `/making-of/<loop>` (Loops tab **Making of** button).
- **Recording** — after each loop phase: `runs/<session>/engine/` (archived Copilot `events.jsonl`, Cursor `stream-json` events + agent transcript), `runs/<session>/calls.jsonl` (one normalized line per model call), `runs/<session>/session-context.json`. Loop phases run Cursor with `--output-format stream-json`.
- **Usage** — `usage-summary.json` counts a headless run once (`dedupedTurns`); Copilot usage adds `credits` / `usd` / `costBasis` from `copilotUsage.totalNanoAiu` (1e9 nano-AIU = 1 credit = $0.01). `cost` stays provider-reported only; nothing is estimated from tokens.
- **`type: "script"` phases** — `eval.command` is the step; no prompt, session, fix attempts or `maxRuns`. hello-aflt `seed-docs` and hello-aflt-seeded `m0` use it.
- **`examples/loops/hello-aflt/`** — default tile dungeon from a docs-only seed (no code / HTML); loop, prompts and checks in `.agentfleet/`; M0 is an agent build checked by `.agentfleet/checks/m0-check.cjs`; `install.sh` copies the seed. Non-default: `examples/loops/hello-aflt-seeded/` (M0 script seed).
- **`aflt space ls [--json]`** (alias of `list`) and the Herdr **aflt sessions** space picker (named spaces only; auto-selects the first when nothing valid is remembered; passes `--space` to `ls` / `resume` / `adopt`).

## What's new (2026-11-23)

- **Copilot live-test fixes** — failed agent runs no longer pass a green eval; fresh Copilot homes get `results/` before `--add-dir`; loop `model` / `config.json` `defaultModel` / `COPILOT_MODEL`; Copilot `usage_record` counts (`estimated` stays char/4 of prompt + final reply); `force` defaults off (`--force` or `"force": true`); `loop run` refuses a non-empty/dirty cwd or one that contains the aflt checkout or the definition unless `--allow-existing`; `--dry-run` prints cwd, permission mode, and model; `aflt doctor` ignores a non-Cursor `agent`; Node `>=20.10`; report in `docs/reports/2026-11-23-copilot-live-test-report.md`.

## What's new (2026-11-22)

- **hello-aflt audit follow-ups** — `--fresh` / new loop runs mint new planner + loop-root sessions (no title reuse of completed/failed peers; mid-run still reuses bound session ids); Cursor transcript sync aggregates multi-step assistant + tool_use and can enrich sparse headless `estimated` usage (still never invents `reported` or USD); prompt teasers strip same-line plan-mode preambles (timeline / memory / History / dashboard); terminal loops freeze the step pipeline so `develop`/`plan` are never left `active`.
- **`aflt loop` UX fixes + portable hello-aflt** — freeze elapsed/budget hours on completed/failed/stopped/paused loops; per-loop token rollup on `state.json` / `loop status` / Loops view (reuse `lib/usage.js`, never invent USD); phase sessions get `parent`/`role` under a `loop-<name>` master so History trees nest; Loops phase tree shows eval scores from stored phase results (`overall` parsed from full eval stdout before truncation); prompt previews skip the plan-mode/pkill preamble (full prompt unchanged for runs); `promptFile` + companion scripts resolve relative to the definition directory. Example: `examples/loops/hello-aflt/` (one-command empty-repo quick start with M0 seed, Copilot-friendly, `improve-gate.js` compares committed HEAD vs working tree; continue with `hello-aflt-improve.json`). **`aflt loop run … --fresh`** restarts a completed loop in the same fleethome (prefer over a new space so the default Loops view still shows it).

## What's new (2026-11-21)

- **`aflt eval measure` coverage (Node 24)** — `node --test --experimental-test-coverage` + path-based `scripts/eval/ndjson-reporter.js`; nested spawns clear `NODE_TEST_CONTEXT` so coverage is not skipped. Best-effort if unsupported.
- **Token usage** — optional `usage` on `runs/<id>/turns.jsonl` + `usage-summary.json` rollups (`lib/usage.js`). Cursor/OpenCode headless request JSON internally when `--output-format` omitted (user-facing text unchanged); Copilot uses `usage_record`/checkpoint/shutdown. Dashboard History shows token meta + chart; memory sessions.jsonl gets a compact rollup. Never invents USD from tokens.
- **Named spaces** — `--space NAME` isolates a fleet under `$HOME/.agentfleet/spaces/<name>` (`aflt space list|create|current|remove|archive|restore|retire|rehome`). `AGENTFLEET_HOME` is internal: aflt sets it for child processes (see the env table); never set it yourself. New spaces get notify off (and, until 1.14.0, a unique dashboard port; now none, since one dashboard serves every space), isolated memory (`space create` also seeds `<space>/memory` as a local git memory repo, best-effort: no commits/remote, config untouched, git failure never fails the create; older spaces are not repaired automatically — `aflt --space <s> memory init <path>` accepts a folder holding only aflt-made content without `--force`, and `memory status` / `doctor` hint at it), and LaunchAgent `dev.aflt.dashboard.<space>` (default label unchanged). Archive+retire how-to: [docs/how-to/retire-a-space.md](docs/how-to/retire-a-space.md).
- **`aflt eval` self-improve (E3)** — `examples/loops/self-improve.json`: measure → score + baseline → plan-next (one small fix) → build → `aflt eval gate --improve` (suite green + score ≥ baseline + RUBRIC GUARD); stop via `aflt eval plateau` (plateau or max rounds, default 3). Autonomous profile: `plannedPhaseGate: "none"`, `allow.*` false (opt in commit/merge via allow + onPass). Helpers: `scripts/eval/improve.js`.
- **`aflt eval measure` (E1)** — hermetic self-measurement (`scripts/eval/`): suite summary + flake rerun, best-effort coverage via `--experimental-test-coverage` + NDJSON reporter, sandboxed CLI smoke, dashboard `/api` contracts; writes `eval/results/<timestamp>.json` (`--json` / `--out DIR`). Never touches real `~/.agentfleet`, live engines, or Herdr.
- **`aflt eval score` / `report` / `gate` (E2)** — deterministic 0–100 score from measure JSON + human-owned `eval/RUBRIC.md`; appends `eval/history.jsonl`; `report` shows latest + trend; `gate` (RUBRIC GUARD) fails if rubric/scoring impl paths change. Qualitative opt-in only; skipped in tests; never calls live engines by default.
- **`aflt loop` (M4)** — multi-phase projects: `type: "plan-next"` planner writes next phases (or `done: true`) to `$AGENTFLEET_HOME/loops/<name>/plan-next.json`; `budget.maxPhases`; loop `goal` / `acceptance` + optional `acceptanceEval`; `plannedPhaseGate` (default `approve` for planned phases). Example: `examples/loops/plan-next.json`.
- **`aflt loop` (M3)** — Loops view in `aflt dashboard --serve` (list, phase pipeline, eval tails, History session links, start/pause/resume/stop/approve, define/edit form). Definitions save only under `$AGENTFLEET_HOME/loops/definitions` (or configured loops dir). Phase `gate: "approve"` → `loop.gate.waiting` + `POST /api/loops/:name/approve` / `aflt loop approve`.
- **`aflt loop` (M2)** — unattended loops via dashboard scheduler (`start` / `pause` + API); `aflt service` macOS LaunchAgent for `dashboard --serve`; opt-in `loop.heartbeat` notify (default off).
- **`aflt loop` (M1)** — multi-phase plan→develop→eval→fix runner (`validate` / `run [--dry-run]` / `status` / `stop` / `resume`). Definition JSON under `examples/loops/`; state in `$AGENTFLEET_HOME/loops/<name>/`; opt-in `loop.*` notify events; memory timeline + status notes when `memoryRepo` is set.

## What's new (2026-11-20)

- **OpenCode engine** — `--engine opencode` for `new` / `run` / `resume` / `spawn` / `memory doc` etc.; headless `opencode run`; resume with `--session`; turn capture from `opencode.db` (read-only); soft `aflt doctor` check.
- **Direct messaging** — opt-in `aflt msg` / `aflt inbox` / `aflt thread` + MCP `read_inbox` / `post_message` (`aflt msg enable`, `--messaging`, or `.agentfleet.json` `{"messaging": true}`).
- **Project↔repo metadata** — portable mappings in `<memoryRepo>/<project>/.agentfleet.json`; inspect with `aflt projects [--json]`.
- **Interactive turn capture** — redacted turns in `runs/<id>/turns.jsonl`; backfill with `aflt turns backfill [--apply]` (Copilot / Cursor / OpenCode).
- **`aflt purge` / `aflt orphans`** — full delete (dry-run unless `--apply`) and orphan/stale scan (`orphans --purge --ids … [--apply]`).
- **Agent docs lifecycle (issue #3)** — safe-boundary checkpoints, note ack, retry/backoff, batched Doc Bot notify after notes (`aflt docs notify …`); archive convention in reporting.
- **Turns → Doc Bot** — `emitTurnCaptured` enqueues turns for batched Doc Bot notify (messaging optional).
- **Notify webhook** — opt-in `config.json` `notify` or `AFLT_NOTIFY_URL`/`KEY`/`HEADER`; events `run.completed` / `run.failed` / `turn.captured` / `loop.*`; `aflt notify test`; flushed before `aflt run` / `aflt loop` exits.
- **Dashboard UX** — Graph zoom/pan/Fit/Spread; History Gantt presets (24h/7d/30d/all), zoom/scroll, marker stacking and count badges (`aflt dashboard --serve`).
- **`aflt memory config`** — refresh template-managed memory root files (`DOC-AGENT.md`, `DOCUMENTATION-PROCESS.md`) after upgrades (dry-run default; `--apply`; optional `--commit`/`--push`); `aflt doctor` hints when `DOC-AGENT.md` is outdated.

---

## What AgentFleet is

AgentFleet tracks, resumes, and orchestrates **Cursor CLI** and **GitHub Copilot CLI** sessions. Chat IDs live in engine-local stores and terminals die on reboot; `aflt` keeps a small local registry under `~/.agentfleet`, launches or resumes the right engine argv into Herdr/tmux/iTerm/WezTerm (or this terminal), runs **headless one-shots** that capture output, and can run a **master → workers** fleet (`spawn`, `wait`, `result`, `send`, `stop`) with optional task messaging and an optional documentarian pass.

It does **not** replace the engines. You (the agent) call `aflt` to create sessions, delegate work, poll status, and collect handoffs.

---

## Install and linking

Requires **Node ≥ 20.10** (`package.json` `engines`; `npm test` needs it). Zero npm runtime dependencies.

Keep **install**, **machine setup**, **project onboarding**, and **workflows** separate:

```bash
npm install -g @wwlib/aflt
# or from GitHub: npm install -g github:wwlib/aflt

# Contributors / checkout:
#   cd ~/github/wwlib/aflt && npm link
#   # or: npm install -g .
#   # or: chmod +x bin/af.js   # git stores it non-executable; symlinks need the exec bit
#   #     for n in agentfleet af aflt; do ln -sfn "$(pwd)/bin/af.js" ~/.local/bin/$n; done
```

Ensure the npm global bin dir (and `~/.local/bin` if you use clone-backed symlinks) is on `PATH`. **Do not** edit users' shell startup files for them — print PATH instructions only. **`@wwlib/aflt` is on the public npm registry**; `npm install -g @wwlib/aflt` is the primary install. GitHub install (`github:wwlib/aflt`) and checkout (`npm link` / `npm install -g .`) remain alternatives.

**Migration** from older clone-backed `~/.local/bin/{aflt,af,agentfleet}` symlinks: after a global npm install, point `which aflt` at the npm binary (remove or replace checkout symlinks). `aflt setup` refuses to overwrite an unrelated `~/.local/bin` name unless `--force`.

```bash
aflt --version            # e.g. "aflt 1.5.0"
aflt --version --json     # {"version":"1.5.0"}

# Machine setup (preview by default; --apply to mutate)
aflt setup                # non-mutating plan
aflt setup --apply        # create $AGENTFLEET_HOME if missing; link aliases if needed
aflt setup --apply --herdr
aflt setup --apply --memory ~/aflt-memory
aflt setup --json

aflt doctor               # read-only: node, home, hc, engines, MCP hints, notify, DOC-AGENT freshness
aflt doctor --json
aflt notify test          # sample webhook POST (requires notify.url / AFLT_NOTIFY_URL)
```

Also install the engine(s) you will use (`aflt setup` reports missing engines but never installs them):

- Cursor CLI: `curl https://cursor.com/install -fsS | bash` (`cursor-agent` / `agent` on PATH). Override with `AGENTFLEET_CURSOR_BIN`.
- Copilot CLI (optional): `npm install -g @github/copilot`. Override with `AGENTFLEET_COPILOT_BIN`.
- OpenCode CLI (optional): [opencode.ai](https://opencode.ai) (`curl -fsSL https://opencode.ai/v2/install | bash`). Override with `AGENTFLEET_OPENCODE_BIN`; data home override `AGENTFLEET_OPENCODE_HOME` (default `~/.local/share/opencode`).
- Herdr (`hc` + optional `herdr-app`) is recommended for interactive sessions but is not required for headless `aflt run` / `spawn`. Pass `--herdr` to `aflt setup` only when you want templates/panel installed.

Optional bash completion: `source /path/to/aflt/completions/af.bash` (completes `aflt`, `af`, and `agentfleet`).

---

## Recommended workflows

Use `--json` when you will parse output. Use `--dry-run` to print the plan without mutating the registry or launching anything. Bound long runs with `--timeout SEC`.

### 1. Delegate a headless task and collect the result

```bash
# Read-only probe (Cursor --mode ask). Omit --force.
aflt run "pong-check" --prompt "Reply with the single word pong and nothing else." \
  --mode ask --cwd "$PWD" --timeout 180 --json

# Editing task — only when you intend file/tool changes. Include --force.
# In the prompt: do not switch to plan mode; do not commit/push/stash/reset/delete
# unless the user explicitly authorized that.
aflt run "fix-tests" --prompt "Fix the failing unit tests in … Acceptance: npm test passes. Do not switch to plan mode. Do not commit." \
  --force --cwd "$PWD" --timeout 600 --json

aflt log fix-tests              # last captured stdout
aflt log fix-tests --path       # path under ~/.agentfleet/runs/<id>/
```

Stdout is the engine's print-mode response. Stderr has progress plus `output: <path>`. Resume the same title later with another `aflt run <title> --prompt "…"`.

### 2. Check status

```bash
aflt ls --json                  # STATUS = lifecycle; HERDR = live runtime; includes project + parent
aflt ls --status active
aflt ls --project my-app --json # filter by stored or derived project name
aflt timeline                   # read-only session tree for cwd's project
aflt timeline --all --json      # every project, grouped
aflt projects --json            # project↔repo mappings + validation problems
aflt dashboard                  # live UI for every space (viewer only; loops run on their own)
aflt dashboard --snapshot /tmp/aflt.svg  # read-only SVG/HTML snapshot (≠ memory dashboard)
aflt memory sync                # opt-in: write cwd project timeline + root DASHBOARD.md
aflt memory dashboard           # regenerate root DASHBOARD.md only
aflt memory config [--apply]    # refresh DOC-AGENT.md / DOCUMENTATION-PROCESS.md (dry-run default)
aflt memory doc [--engine cursor|copilot|opencode]  # Doc Bot session (DOC-AGENT.md)
aflt memory sync --all --commit --push  # nightly: sync + commit generated + push
aflt children --json            # workers of this master, or a summary of masters
```

`STATUS` is saved lifecycle (`active` | `paused` | `done`). A process exit does **not** mark the task done — use `aflt done`. `HERDR` is live runtime from `hc ls`: `running` | `shell` | `exited` | `missing` | `unknown` | `-`. `aflt ls --json` also includes derived `workerStatus` (same rules as `aflt children --json`) plus effective `project` and `parent`. `aflt ls` never writes the registry. `aflt timeline` is strictly read-only (no registry/Herdr writes). `aflt dashboard` does not mutate the registry/Herdr by default (local UI / snapshot; not `aflt memory dashboard`); it always may append local interactive turns under `runs/<id>/turns.jsonl`. `--capture-completions` explicitly writes memory-repo completion notes and receipts. Default UI is a collapsible history tree with an activity-only Gantt (completed/failed turn markers) and a shared state filter (star graph remains a selectable view). History and Graph share one vocabulary and colors: **Working** (green), **Waiting** (orange), **Idle** (gray), **Completed** (blue), **Failed** (red). History matches graph interactions for badges/waiting/working markers, click → detail, SSE updates, double-click → Herdr focus (loopback-only; remote clients get a Mini-only note); History row hover popups are off — only Gantt marker hover shows prompt/reply. Timeline scale is controllable (zoom buttons + ctrl/⌘-wheel or pinch, drag-to-pan, presets 24h / 7d / 30d / all); overlapping markers stack or collapse into a count badge that expands on click so every turn stays selectable. Click a row for “where we left off” + prompt/reply history from `runs/<id>/` (plus status notes / completions). Interactive launches record a prompt receipt into `runs/` without scraping Herdr. Live graph positions persist across SSE updates and settle; Graph supports zoom (buttons + wheel/pinch), drag-to-pan, Fit-to-view, and a Spread slider for force-layout elasticity (defaults to a tighter fit-to-view layout). **Working** / **open** mean the agent is actually working (Herdr OSC 7501 `status=working`, or a live headless `runPid`) — not merely `herdr.runtime=running` (pane/process alive; Herdr’s Agents panel shows those as idle). Registry-`active` alone does not count; a completed/idle turn on a still-live pane is **Idle** (registry `status` unchanged). Project badges/rings/filters roll up from session live states only (`waiting > working > failed > idle > completed`; no sessions → idle), never from a project-level open/active flag. Memory-only folders with **no sessions** (`fromMemoryOnly`) are grouped at the bottom of History under **No sessions (N)** (collapsed by default; expand/collapse is kept across SSE); they stay clickable for notes/docs, are omitted from the Graph, and do not count toward Active projects. A **Hide dormant** toggle (default on, persisted in `localStorage`) hides projects whose roll-up is idle/completed and whose last activity is older than the same 24h Active window — working/waiting/failed are never hidden; a count like “12 dormant hidden” is shown. **Show archived** (off by default, `localStorage`) reveals `archived` sessions (dimmed); Graph Spread and timeline preset/view also persist in `localStorage`. Row/detail actions Archive / Unarchive / Delete and project “Archive all idle/completed sub-agents” use loopback-only POSTs with the same `x-aflt-action-token` as Herdr focus (remote clients get the Mini-only note). Legacy project `af` aliases to `aflt` for dashboard hubs and memory sync/dashboard folders.

### 3. Orchestrate workers from a master

```bash
aflt master --goal "Split auth into helpers + tests" --cwd "$PWD" --headless --force --json
# or interactive (default): drops into Herdr with templates/orchestrator.md

aflt spawn --parent <master> --engine copilot --task "helpers" --prompt "…" --force --detach --json
aflt spawn --parent <master> --engine cursor  --task "tests"   --prompt "…" --force --detach --json

aflt wait --parent <master> --timeout 900 --json
# exit 0=all done, 1=failed/stopped, 2=timeout, 3=waiting (needs input)

aflt children <master> --json
aflt result <worker-id> --json
aflt result <worker-id> --require-fresh   # exit 1 if handoff is stale
aflt tail <worker-id> -n 80
aflt send <worker-id> "Please also cover edge case X"
aflt stop <worker-id>                     # or: aflt stop --all-children <master>
```

`aflt spawn` **blocks** until a headless worker finishes unless you pass **`--detach`**. Prefer `--detach` over shell `&` (backgrounded wrappers can die while the engine keeps running). Prompts must be **self-contained**: exact paths, acceptance criteria, and what not to touch. Workers do not share the master's context.

If you *are* the master (launched via `aflt master`), your env already has `AGENTFLEET_ID`, `AGENTFLEET_PLAN`, `AGENTFLEET_RESULT`, `AGENTFLEET_ROLE=master`. Re-read `$AGENTFLEET_PLAN` and run `aflt children --json` on restart. Write the plan only at `$AGENTFLEET_PLAN` and the final summary at `$AGENTFLEET_RESULT`. Do not edit project files yourself.

### 4. Design a loop before writing a controller

Map every need to an aflt feature first. Write controller code only for a need no row covers.

| Need | aflt feature |
|---|---|
| An AI makes a change and a check judges it | `run` phase: `prompt`/`promptFile` + `eval.command` |
| Retry until the check passes | `maxFixAttempts` (eval output becomes the fix prompt) |
| Rounds whose brief depends on the last result | `type: "plan-next"`: the planner writes the next phases with inline prompts, or `{ "done": true }` |
| The AI must not change the judge | `protected.paths` with `"source": "base"`, `workdir.mode: "worktree"` |
| Cheap check before an expensive one | `verify.tier1.command` (runs after a passing eval) |
| Time, run and phase limits | `budget.maxRuns` / `maxHours` / `maxPhases` |
| Stop for a human after repeated failures | `escalation.afterFailedRounds` |
| Human approval | phase `gate: "approve"`, `plannedPhaseGate` |
| Engine outage | ordered `engines` failover |
| Command-only setup | `type: "script"` |

Rules:

- Do not start AI work (`aflt spawn`, `aflt run`, an engine CLI) from a `script` phase when the table covers the need. The runner cannot retry, fail over, time out, gate or budget work it did not start.
- Gaps today: a round that should be rolled back and skipped instead of retried, a judge outside the loop's `cwd`, and round-count stop rules ([design note](docs/self-improving-loop-design.md#script-phase-workers-in-the-making-of)). If you work around one with a script controller, name the gap in your status note or the loop's README, and set `AFLT_LOOP_WORKER_OK=<gap>` for the `aflt spawn` calls. Without it, each spawn from a loop phase prints a warning to stderr. Either way the runner records a `loop.worker.spawned` history event, the making-of shows the reason, and the worker is tracked (`loop-worker`), but aflt only sees the script's exit code.
- Before running, check `aflt loop run <file> --dry-run`: script phases show `engine=null session=null … permission=no-agent`. If every phase shows that, aflt is running no AI work itself.

---

## Gotchas and safety rules

- **Do not switch to / prompt for plan mode** unless the user asked for a plan. For Cursor headless read-only work use `--mode ask`. Omit `--mode` (and pass `--force` only when edits are intended) for implementation work. Never add “enter plan mode” to a worker prompt.
- **Parse `--json`**, not table text. Confirm flags with `aflt help` or `--dry-run`.
- **`--force` is an explicit tool/write grant**, not “skip the prompt.” Cursor: `--force` auto-approves tools/shell. Copilot: `--force` maps to `--allow-all-tools`. Interactive Cursor `new`/`resume` does **not** change Cursor `--force` behavior. Omit `--force` for text-only / read-only prompts.
- **`--allow-all` (alias `--yolo`) is a stored, persistent grant.** Unlike `--force` (one launch only), it sets `allowAll: true` on the session so every later resume / Herdr-panel launch / loop phase runs Copilot `--allow-all` (tools + paths + URLs) or Cursor `--force` without prompts. Space default: `config.json` `"allowAll": true` or `AFLT_ALLOW_ALL=1`; clear per session with `--no-allow-all`. Use only in spaces where the user wants unattended agents.
- **`--trust` is not `--force`.** `aflt run` / `aflt resume` pass Cursor `--trust` by default (skips the workspace-trust dialog). Use `--no-trust` to keep the dialog.
- **Do not commit, push, stash, reset, switch branches, or delete files** unless the user explicitly authorized that exact action. `aflt rm` removes registry rows and af-owned files under `$AGENTFLEET_HOME` (results/, plans/) only — never `runs/<id>/` logs, the project, `~/.cursor`, or `~/.copilot`. Prefer `aflt rm --dry-run` first. **`aflt purge`** (or `aflt rm --purge`) is the full-delete path: registry + `runs/<id>/` + engine chat when mapping is certain; **dry-run by default**, pass `--apply` to mutate; never touches Herdr. Prefer `aflt purge` dry-run before `--apply --yes`. `aflt orphans` scans for orphan/stale artifacts (non-destructive); selective purge requires `--purge --ids … [--apply]`. **`archive` means a restorable zip:** use `aflt space archive` (optional `--project NAME` shortcut). **`aflt archive` / `aflt unarchive` are deprecated** (registry soft-hide only; migrate with `aflt space rehome --archived --to …` then `space archive`). Legacy `archived` rows still list with `--archived`. Dashboard/live-view per-session Archive actions are removed. If a session is running/waiting (live `runPid` or Herdr working/blocked), `aflt stop` first; `--force` on `rm`/`archive`/`purge` does **not** stop the process. **`aflt rm` / `aflt purge` / `aflt stop` prefer an exact id or title.** On a human TTY, a fuzzy-only query may prompt to confirm/pick; **agents and scripts never get prompts** (non-TTY / `--json` stay exact-only with a did-you-mean hint) — always pass exact ids/titles. Pass multiple `rm`/`purge` targets as separate args.
- **Never print secrets** (tokens, `CURSOR_API_KEY`, MCP auth, `.env`).
- **Keep tests hermetic** if you work in this repo: use a temp `AGENTFLEET_HOME`. Never point tests at the real `~/.agentfleet` or the live Herdr.
- **Resume with the same cwd/workspace** the chat was created in. `aflt cwd` updates the registry folder/branch but does **not** move a live Herdr tab — `aflt resume` (and optionally `aflt adopt`) after.
- **Cursor interactive `aflt wait` cannot see turn-complete** (no OSC 7501). Wait will stay `running` until timeout (exit 2) or the terminal exits. Use `aflt tail` / `aflt result`, or Copilot interactive if you need `waiting`.
- **Copilot folder-trust prompt:** answer with `aflt send <id> "1"`.
- **Do not send `aflt run` through Herdr.** Headless print-mode only.
- **`--mode plan`** is a Cursor headless flag (read-only plan). Do not use it as a substitute for implementation, and do not tell an interactive Cursor agent to enter plan mode.
- After `aflt send` to an interactive worker, `aflt wait` ignores stale Herdr `done`/`idle` for `--send-grace` seconds (default 15, or `AGENTFLEET_SEND_GRACE`).
- Exit **75** = critical registry write failed after a run (result may still be printed; `--json` includes `registryWriteError`).

---

## Commands and flags

Global exit codes: `0` ok · `1` error · `2` wait timeout · `3` waiting · `75` critical registry write after a run.

Supporting commands accept **`--json`** and/or **`--dry-run`** as noted. `--dry-run` must not mutate registry or state.

### Version and help

```bash
aflt --version | -v | version [--json]
aflt help
```

### Terminal UI and wizard

```bash
aflt --interactive [--view loops|alerts] [--select LOOP|SPACE/LOOP]   # TTY + optional ink + react; every space at once; P shows one; n starts something new
aflt wizard [<recipe>] [--set name=value ...]   # TTY + optional @clack/prompts: recipe, engine, model, project folder, summary, then the loop starts
aflt wizard --list [--json]
aflt wizard <recipe> [--set name=value ...] [--dry-run] [--print] [--json]   # preview only
```

See `docs/interactive-tui.md` and `docs/wizard-recipes.md`.

### Create, register, list

```bash
aflt new "<title>" [--cwd DIR] [--prompt "..."] [--model X] [--engine cursor|copilot|opencode]
                   [--project NAME] [--force] [--messaging|--no-messaging] [--tag T]... [--dry-run]
# create-chat / mint UUID → register → interactive launch

aflt add "<title>" --chat <id> [--cwd DIR] [--model X] [--engine cursor|copilot|opencode]
                   [--project NAME] [--tag T]... [--prompt "..."]
# For --engine copilot, --chat is the Copilot session UUID

aflt import [--engine cursor|copilot] [cursor|copilot]
# List local chats to register. Default engine follows AGENTFLEET_ENGINE/config (builtin: cursor).
# Cursor: scan ~/.cursor/chats. Copilot: list ~/.copilot/session-state (or import by id).

aflt import --engine copilot [<id|prefix>...] [--title T] [--tag T]...
            [--cwd DIR] [--limit N] [--json] [--all] [--dry-run]
            [--allow-missing] [-i|--pick]
# --title only with a single id. -i requires a TTY.

aflt ls [--status S] [--tag T] [--project NAME] [--all] [--archived] [--json]
# --json includes effective project + parent on every row
# Archived hidden by default; --archived or --all includes them

aflt timeline [<project>] [--all] [--json] [--since <date>]
# Read-only project session tree (no registry/Herdr writes). Default project =
# AFLT_PROJECT, else cwd project. Chronological roots + indented children; best-effort
# git commits in each session window (location-filtered when project↔repo metadata
# exists; inferred vs confirmed attribution; deduped per project). --since ISO or
# YYYY-MM-DD. Exit 0 when empty.

aflt projects [<id>] [--json]
# Read-only project↔repo mappings + checkout validation (memory
# <project>/.agentfleet.json + config.json repositories). No writes.
# Schema: docs/PROJECT-REPO-METADATA.md

aflt dashboard [--serve] [--port 8787] [--host 127.0.0.1] [--json] [--capture-completions]
 [--run-loops [--scheduler-dry-run]]
# Serves by default; --serve is an optional alias (LaunchAgent / scripts keep it).
# Live local activity dashboard (read-only by default). Default bind 127.0.0.1:8787.
# Space switcher: UI dropdown + ?space= read/write another fleet home (request-scoped;
# does not change AGENTFLEET_HOME). SSE stays on the launched space; mutations
# target the viewed home (GET /api/spaces lists homes). The dashboard never starts
# loops on its own: Loop start/resume/approve/retry in a viewed space make sure a
# background runner exists (ensureLoopRunner: detached `aflt loop resume`, log
# <space home>/logs/loop-<name>.log). --run-loops (deprecated, removed next release)
# brings back the old in-process loop starter.
# History-first UI (tree + activity-only Gantt markers with zoom/pan/presets);
# Graph toggle keeps the star view (zoom/pan/fit + Spread slider). Shared states:
# Working/Waiting/Idle/Completed/Failed. Click a row for prompt/reply history
# (GET /api/history). Blocks until SIGINT/SIGTERM.
# Not the same as aflt memory dashboard.
# --capture-completions opts into redacted Task Complete status notes in memory.
# Interactive turn capture always appends redacted rows to runs/<id>/turns.jsonl
# (Gantt markers); memory notes stay gated by --capture-completions.

aflt dashboard --snapshot <file.svg|html>
# Standalone SVG or self-contained HTML snapshot of the activity UI (no server).

aflt turns backfill [<id|title>...] [--engine copilot|cursor|opencode|all] [--apply] [--json]
# Import interactive Copilot (events.jsonl user↔assistant loops and optional
# session.task_complete) / Cursor (unique transcript) turns into
# runs/<id>/turns.jsonl. Dry-run by default; --apply writes. Idempotent (dedupe);
# also patches existing rows that lack a prompt. Does not write memory
# status-notes. emitTurnCaptured enqueues redacted turns for batched Doc Bot
# notify (flush after a dated note; messaging optional).

aflt memory | aflt memory where [--json]
# Resolved memory repo path + source (env|config), or hint to run init (exit 1).

aflt memory init <path> [--force] [--json]
# Create/register a local project-memory git repo (never remote, never commit).
# Writes README/.gitignore/.aflt-memory.json/DOC-AGENT.md/DOCUMENTATION-PROCESS.md
# when missing; sets config memoryRepo. A non-empty folder without the marker is
# refused unless --force, EXCEPT when it only holds aflt-made content (managed root
# files + project folders with _aflt/ and/or status-notes/): then no --force needed.
# memory status / doctor hint "run aflt --space <s> memory init <path>" when the
# memory folder is not initialised.

aflt memory sync [<project>...] [--all] [--include-adhoc] [--dry-run] [--json] [--no-redact]
 [--active-days N] [--commit] [--push]
# Write <repo>/<project>/_aflt/timeline.md + sessions.jsonl (registry read-only), then
# regenerate root DASHBOARD.md (complete Active/Dormant table for all memory-repo +
# registry projects — a one-project sync does not wipe other rows). Sessions
# (open/idle/total): open=running only; Herdr-exited active → idle. Legacy af→aflt.
# Default: cwd / AFLT_PROJECT. --all skips adhoc unless --include-adhoc or named.
# Human README/dashboard.md/status-notes created only if missing; never overwritten.
# Also rewrites <project>/_aflt/messages/ and tasks/ dated markdown + JSONL from
# the fleet message and task logs (idempotent; redacted). Off with config.json
# memory.mirrorCoordination false or AFLT_MEMORY_MIRROR=0.
# Redaction ON for generated files. --active-days N (ET calendar days; default 14;
# else config.json memoryActiveDays; flag > config > 14). Doc-bot summary block in
# DASHBOARD.md is preserved verbatim when markers exist.
# --commit: stage DASHBOARD.md + */_aflt/** and commit ("memory: sync YYYY-MM-DD");
# refuses if the index already has staged changes; never stages human README /
# per-project dashboard.md / status-notes. --commit --dry-run is an error. --push
# requires --commit; pushes to @{u} when a commit was made or the branch is ahead
# (never force / never add remotes). Nightly: aflt memory sync --all --commit --push.

aflt memory dashboard [--dry-run] [--json] [--no-redact] [--active-days N]
# Regenerate root DASHBOARD.md only (no per-project _aflt/ writes). Same dry-run /
# json / redact / active-days semantics as sync.

aflt memory config [--apply] [--json] [--no-redact] [--active-days N] [--commit] [--push]
# Refresh template-managed memory-repo root files (DOC-AGENT.md,
# DOCUMENTATION-PROCESS.md) against package templates. Dry-run by default
# (up-to-date / would-update / missing + short diff). --apply writes the template
# (keeps *.bak only when the existing file had local edits). Then regenerates
# root DASHBOARD.md like memory dashboard (doc-bot summary block preserved).
# Never touches per-project README / status-notes. --commit requires --apply
# (refuses dirty index; stages DASHBOARD.md + managed roots only); --push
# requires --commit. Never commits unless asked.

aflt memory doc [--engine cursor|copilot|opencode] [--dry-run] [--json] [--force]
# Launch a portable Doc Bot `aflt run` session (title doc-bot) in the memory
# repo using DOC-AGENT.md as the prompt. Works with Cursor CLI or Copilot CLI.
# --dry-run does not create a session or start an engine.

aflt memory status [--json]
# Read-only: repo + git dirty count + per-project folder/lastSync/sessions/stale.

aflt sync [--dry-run] [--json]
# Persist last-known Herdr runtime evidence (does not change status/lastUsed)
```

`aflt timeline` is read-only. Default project: `<project>` arg → `AFLT_PROJECT` → cwd's derived project. Text shows local times (JSON keeps ISO UTC). Commits come from each session's own cwd (`commitsReason`: `not-git` / `missing-cwd`); an open-ended row that is not a live run is bounded at `lastUsed` (`open-ended` when it never ran).

`aflt dashboard` is a separate top-level command from `aflt memory dashboard`. It serves a local activity UI (the default; `--serve` is an alias; default bind `127.0.0.1:8787`) or writes an SVG/HTML snapshot (`--snapshot`). Default view is a collapsible project/session tree with an **activity-only** Gantt timeline (most recent activity first; dormant projects collapsed; state filter: Working / Waiting / Idle / Completed / Failed — same labels and CSS `--state-*` colors as the Graph legend, detail badges, and stats). The timeline shows markers only for finished turns (blue = completed, red = failed) at each turn’s completion time; no working/idle span bars. Time scale is zoomable (buttons + ctrl/⌘-wheel/pinch), pannable (drag), and has quick presets (24h / 7d / 30d / all); overlapping markers stack or group into a count badge that expands on click/hover so every turn stays selectable. Hover a marker for that turn’s prompt + reply (truncated, redacted like `/api/history`); markers appear only on the session that produced them (project rows never roll up child markers). The star graph is optional and defaults to a tighter fit-to-view layout with zoom (buttons + wheel/pinch), drag-to-pan, Fit-to-view, and a Spread slider controlling force-layout link distance / repulsion (`localStorage`). History rows share Graph badges (waiting `?` / working spinner) and click → detail / Esc / SSE / double-click → Herdr focus (same loopback-only `/api/herdr/focus` token flow; remote LAN clients see a Mini-only note) — **no History row hover popups** (Graph node tooltips stay). Selecting a row opens a history panel (latest completion / status note / open doc checkpoints, then prompt↔reply pairs from run logs, newest first). Issue #2 cross-session messages appear in the history panel and as simple row markers (`messages` / per-row `messageMarkers`; queued→waiting, read→idle, completed→completed). Background refreshes never mutate the registry or Herdr; they may append local interactive turns under `runs/<id>/turns.jsonl` (History Gantt). Memory status-note writes require `--capture-completions`. All served text is redacted; write/action endpoints remain loopback-only. It never resumes or launches agents; errors appear in the sidebar. Snapshots cannot focus Herdr. The graph keeps node positions across SSE ticks and cools the force layout until it settles (reheat on node add/remove or resize). Stats Working / Waiting / Idle / Completed / Failed follow the same live filter state as History/Graph (OSC working or live `runPid`, not bare `herdr.runtime` or registry `active`). Project hubs, History project rows, detail badges, and state filters share one roll-up: `waiting > working > failed > idle > completed` from member sessions only. Sessionless memory projects are History-only (bottom **No sessions** group) and never inflate Active project counts or Graph hubs. **Hide dormant** (Graph + History) uses the same 24h threshold as Active projects and re-lays out the Graph on toggle and SSE. **Show archived** reveals soft-archived sessions; Archive/Delete POSTs are loopback + action-token only (same as `/api/herdr/focus`). Timeline preset/view and Graph Spread prefs persist in `localStorage` with Hide dormant / Show archived.

Session activity is separate from lifecycle: green spinning ring = Working,
blue = Completed, orange dashed ring / `?` = Waiting, gray = Idle, red = Failed.
Herdr `done` indicates a completed turn, not an input request. Completion survives a following
idle signal but clears on new work or a new send; send grace suppresses stale
completion. `herdr.runtime` pane-alive with OSC idle/null (typical Cursor) is **Idle** for Working counts — same as Herdr’s Agents panel. Headless workers use live pid. Spinners respect
reduced motion. Registry lifecycle is unchanged.

Long session-node labels use the first nine and last six ID characters
(e.g. `pla-funne...29c501`); the full ID remains in Graph popups and actions. Graph session popups contain
only activity state, session ID, engine, saved lifecycle status, and Herdr
runtime status. Project popups show only the Doc Bot summary. A 450 ms rollout
grace period lets the pointer enter a Graph popup to select/copy text; hovered popup
content and position stay stable across live updates. Empty graph clicks and
Escape immediately dismiss popups, including focused or pending hints.

Native Copilot `session.task_complete` summaries appear in session/project
details (and optionally as memory status notes — see below). History Gantt turns
are separate: live refresh and `aflt turns backfill` record ordinary Copilot
user↔assistant loops from `events.jsonl` even when `session.task_complete` is
absent. `aflt dashboard --capture-completions` opts into writing each
successful Task Complete event to a dated project `status-notes/` file in the
configured memory repo. Existing events are backfilled, then new events are
captured on refresh. `_aflt/task-completions/` holds generated receipts: never
hand-edit them. They prevent duplicates, including after a note is archived.
Capture redacts sensitive values, never overwrites human notes, never changes
registry/Herdr state, and never commits, pushes or automatically runs Doc Bot.
Failures are visible in the dashboard. Default serving and all snapshots stay
read-only; do not use `--capture-completions` with `--snapshot`. Messages require
actual successful native events, not just an idle or completed runtime signal.

`aflt memory doc` creates a `doc-bot` session in project `aflt-memory`.
It also recognizes legacy `memory-doc` sessions to avoid duplicates; use
`aflt rename memory-doc doc-bot` to rename an existing session without changing
its ID or chat history. If both names exist, `doc-bot` takes precedence.

`aflt memory` is opt-in and never auto-syncs. Resolution: `AFLT_MEMORY_REPO` → `config.json` `memoryRepo`. Optional `--commit` / `--push` on `sync` stages root `DASHBOARD.md` and `*/_aflt/**` (human files stay unstaged). Layout: root `DASHBOARD.md` is generated (Active/Dormant; default 14-day ET window via `--active-days` / `memoryActiveDays`; doc-bot summary markers preserved verbatim); `<repo>/<project>/_aflt/` is generated (never hand-edit); `<project>/README.md`, `dashboard.md`, `status-notes/` are human/Doc Bot files that aflt creates only if missing and never commits (never write `DASHBOARD.md` inside a project folder — that name is root-only). Redaction (default on) covers generated files only: home → `~`, private IPs, `*.local`, emails, token-like strings, long hex/base64 (not the preserved doc-bot block). `adhoc` (home/tmp one-offs) is excluded from `--all` unless `--include-adhoc`. Nightly flow on the Mini: `aflt memory sync --all --commit --push` (commits `memory: sync YYYY-MM-DD` only when something changed; exits non-zero if push fails or there is no upstream), then optionally `aflt memory doc` to update the Doc Bot summary in `DASHBOARD.md` (separate commit, only when instructed). `DOC-AGENT.md` in the memory repo is the portable documentarian prompt; `aflt memory init` writes it (and `DOCUMENTATION-PROCESS.md`) when missing; refresh after upgrades with `aflt memory config` / `--apply` (`aflt doctor` hints when outdated). `aflt memory doc --engine copilot` is the same role on a work laptop that has Copilot CLI instead of Cursor.

With a configured memory repo, the live dashboard's **Project status & docs**
selector shows each project's Doc Bot progress/blockers and opens its README,
project dashboard, and ten latest dated live status notes as read-only Markdown
(redacted, max 32 KiB per document). The reader renders Markdown locally with a
source-view toggle; raw HTML is escaped, images are not loaded, and relative
links can open only included documents. Selecting a graph/session node selects its
project's context. Changes appear on the existing live refresh; it does not run
sync or Doc Bot. HTML snapshots embed this reader for offline use; SVG project
tooltips include the summary and document titles. Memory-only projects are
included, and document read errors are surfaced without hiding session activity.

### Model usage

```bash
aflt usage [--space S] [--project P] [--since DUR|DATE] [--by project|bot|model] [--json]
# Read-only: every space (fleet root = "(fleet root)" or "root"); --space is a filter, never a selection.
# Runs, prompt/response/total tokens, duration per project (+ model rows), bot or model.
# Markers: OTHER = non-Cursor model via Cursor (Cursor Other Models subtotal), own = Cursor
# model, ? = unclassified Cursor model, copilot/opencode = other backend (not in that subtotal).
# Approximate name heuristic; config.json "usage" {cursorOwnModels, otherModels, mode}.
# Tokens: unknown (JSON null) is never 0; "~" = estimates included; "+" = some runs unknown.
```

See [docs/reference/model-usage.md](docs/reference/model-usage.md).

### Headless run and logs

```bash
aflt run "<title>" --prompt "..." [--cwd DIR] [--model X] [--engine cursor|copilot|opencode]
 [--project NAME] [--mode ask|plan] [--force]
 [--output-format text|json] [--timeout SEC]
 [--messaging|--no-messaging] [--no-docs]
 [--dry-run] [--json]
# Create or resume, capture output, exit. --mode is Cursor-only.
# If the session is role=master and exits 0, may trigger aflt docs (skip with --no-docs).

aflt log <title|id> [--path]
```

Timeout on a headless run exits **124**.

### Holdout (sealed evaluation)

```bash
aflt holdout init <dir> [--key PATH] [--json]
aflt holdout seal <dir> [--keep-staging] [--json]
aflt holdout score <dir> --predictions <file> [--judge-engine E] [--judge-model M] [--json]
aflt holdout status <dir> [--json]
```

Loop definitions may set `holdout: { scorer, readDeny, report: "every-round", select: false, judge?, predictions? }`. The scorer may live outside `cwd` (snapshotted at loop start). **`readDeny`** is enforced **post-hoc** after the agent step: scan `runs/<id>/calls.jsonl` for read tools and shell commands that touched a denied path (relative patterns resolve against loop `cwd`); violations fail the phase and never change holdout scoring. `readDeny` works without a `holdout` block. Holdout scores live in `state.holdoutHistory` and never gate phases. `aflt holdout init` refuses `--key` inside the project git repo; default keys under `~/.aflt-holdout-keys/` use directory mode `0700`. See `docs/how-to/holdout-evaluation.md` and `examples/loops/holdout-improve/`.

### Eval measure + score + improve (milestones E1–E3)

Hermetic self-measurement, deterministic scoring, and an opt-in self-improve loop. Never mutates the real registry or calls live engines from measure/score/gate/plateau.

```bash
aflt eval measure [--json] [--out DIR]
# Writes eval/results/<timestamp>.json (suite + flakes + coverage + CLI smoke + dashboard API).
# Sandbox: throwaway AGENTFLEET_HOME. Coverage via --experimental-test-coverage + NDJSON reporter; unavailable → recorded, measure still ok.

aflt eval score [results-file] [--json] [--history PATH] [--qualitative] [--results-dir DIR]
            [--write-baseline PATH] [--max-rounds N]
# Score latest (or given) measure JSON against eval/RUBRIC.md (0–100).
# Appends one JSON line to eval/history.jsonl (gitignore; override with --history).
# --write-baseline records improve baseline (bare flag → eval/improve-baseline.json).
# --qualitative is opt-in and always skipped when AGENTFLEET_TEST=1 or
# AFLT_EVAL_SKIP_QUALITATIVE=1; default path never spawns engines.

aflt eval report [--json] [--history PATH] [--limit N]
# Human-readable latest score + trend (delta) from history.jsonl.

aflt eval gate [--json] [--base REF] [--paths a,b]
           [--improve] [--baseline PATH] [--results PATH] [--results-dir DIR]
           [--history PATH] [--score N]
# RUBRIC GUARD: exit 1 if protected paths changed vs --base (default HEAD).
# Protected: eval/RUBRIC.md, scripts/eval/score.js, scripts/eval/rubric.js.
# --improve also requires suite green + score >= baseline (self-improve gate).

aflt eval plateau [--json] [--baseline PATH] [--history PATH] [--max-rounds N] [--rounds N]
# stop=true when score plateaued vs previous round/baseline or rounds >= max (default 3).

aflt loop validate examples/loops/self-improve.json
aflt loop run examples/loops/self-improve.json --dry-run
# E3 improve loop: measure → score+baseline → plan-next (one fix) → build → gate --improve.
# Autonomous profile: plannedPhaseGate "none"; allow.commit/merge/push false (document-only
# until a human enables them for onPass commit/merge). Reuses loop.* notify + memory notes.
```

Implementation: `scripts/eval/` (no new npm deps). Generated `eval/results/`, `eval/history.jsonl`, and `eval/improve-baseline.json` are gitignored. Hermetic tests: `test/eval-e1.test.js`, `test/eval-e2.test.js`, `test/eval-e3.test.js`.

### Loop runner (milestones 1–4)

Long-running phases without a bot waking aflt: each phase runs a prompt in a Cursor/Copilot/OpenCode session, then an eval command; on failure the eval output is sent back as a fix prompt (up to `maxFixAttempts`). State is atomic under `$AGENTFLEET_HOME/loops/<name>/state.json`; a runner lock prevents two runners on one loop. On `run`/`resume`, a stale lock whose pid is dead is cleared, and only child processes recorded on that dead runner lock are reaped (no pattern kills). Prompts are always argv data (no shell interpolation). `onPass` (`none`|`commit`|`merge`|`push`) only runs when loop-level `allow` flags permit (default all false); a failed commit/merge/push after a green eval fails the phase (`loop.phase.onpass_failed`), and `nothing to commit` still succeeds.

```bash
aflt init <name> [--dir PATH] [--guidance FILE] [--engine E] [--yes] [--existing] [--isolated]   # new looped project; --guidance copies into docs/guidance/
aflt loop init [--engine E] [--model M | --build-model M --plan-model M] [--var k=v]... [--dry-run] [--force] [--isolated] [--no-check] [--json]   # draft .agentfleet/loop.json from SPEC.md/AGENTS.md; models checked with the engine first
aflt loop validate <file.json> [--json]
aflt loop run <file.json> [--dry-run] [--json] [--fresh] [--force] [--allow-existing] [--create-worktree]
aflt loop continue <name|file.json> [--dry-run] [--detach] [--json] [--force] [--allow-existing]
aflt loop start <file.json> [--json] [--fresh] [--no-run]   # register + start a background runner, no dashboard needed (idempotent; completed refuses unless --fresh)
aflt loop pause <name> [--json]
aflt loop status [name] [--json]
aflt loop stop <name> [--json]
aflt loop resume <name> [--detach] [--json]   # run in this process from saved state; --detach starts a background runner
aflt loop approve <name> [--json] [--no-run]  # release gate: "approve", then start a background runner
aflt loop budget <name> [--max-tokens|--max-runs|--max-hours|--max-phases N|unlimited] [--resume] [--json]   # update every definition copy; --resume starts a background runner
aflt loop retry <name> [--phase id] [--no-run] [--json]   # reset a failed phase, then start a background runner
aflt loop reload <name> [<file>] [--dry-run] [--json]   # apply your edits to the loop config (between steps when running); never starts a runner
aflt loop model <name> [<id>] [--engine E] [--phase ID] [--no-check] [--json]   # check with the engine, save to every copy, use from the next phase; no id = show
aflt models [--engine E] [--refresh] [--json]   # model ids the engine offers (cursor-agent models / opencode models, saved 24 h; Copilot known ids)
aflt making-of <name> [--out file.html] [--serve] [--with-files] [--json]   # review every AI call + commit
```

`--fresh` on `run` starts a new state (0 of N phases) when the loop already completed in this fleethome (without it, completed loops return `loop already completed` and do no work). Prefer `--fresh` over creating a space so the default dashboard Loops view still shows the run. To append phases on a completed loop without wiping history, edit the same loop file and run `aflt loop continue <name>` (tutorial: Continuing a finished loop). `loop run` on a completed loop whose file gained phases no longer mutates state — it prints a continue hint. `loop start` on completed likewise refuses without `--fresh` (no silent reset); the dashboard surfaces that refusal when using **Start**.

Definition keys: `name`, `project`, `cwd`, `engine` (optional — omit to follow `AGENTFLEET_ENGINE` / config / cursor), optional ordered failover `engines` (primary precedence: phase `engine` > `engine` > `AGENTFLEET_ENGINE` > `engines[0]` > config > cursor; on `cli_missing`/`auth_required`/`usage_limit`/`rate_limit`/`model_unavailable` a phase reruns the same attempt on the next installed engine with session `<session>-<engine>`, never on an eval failure; notify/history `loop.engine.failover`), `allow`, `budget` (`maxRuns` / `maxHours` / `maxPhases` / optional `maxTokens`), optional `goal` / `acceptance` (or `acceptanceCriteria`) / `acceptanceEval` / `plannedPhaseGate` (`approve`|`none`, default `approve` for phases appended by plan-next), `phases[]` (`id`, optional `type: "run"|"plan-next"|"script"` (`script`: `eval.command` is the whole step — no AI call, prompt, session or fix attempts; not counted in `maxRuns`), `engine`, `session`, `model`, `prompt`|`promptFile`, optional per-phase `title` (short human label; max 200; shown as `id · title`), optional per-phase `acceptance` (alias `acceptanceCriteria`; human-readable definition of done, appended to run/fix prompts; max 4000 chars), `eval.command` string|argv, `eval.passRegex` (legacy), `eval.minOverall` / `eval.minTiers` / `eval.noRegress` (parse eval JSON), `eval.coverage` (`tiers`, `minCasesPerTier`, optional `command`, `fixture`, `minUpdateChains`; fails eval with fix attempts when fixture probes are thin), `eval.infraRetries` (+ optional `infraExitCodes` / `infraPattern` for script phases), `eval.exitCode`, plan-next `targetOverall` (skip planner when live score ≥ target), `maxFixAttempts`, `onPass`, optional `force` boolean default **false**, optional `gate: "approve"`). A phase is done when the agent exits cleanly, eval passes, any gate is approved, and `onPass` commit/merge/push succeeds (a failed onPass fails the phase). Protected baseline (`phaseState.baseSha`) is recorded after an approval gate, not before it. Loop-level `model` and `force` apply when a phase omits them. Resolved model: phase → definition → `COPILOT_MODEL` (Copilot only) → `config.json` `defaultModel` (alias `model`). `loop run` refuses a cwd that is not a clean empty git repo, or that contains the aflt checkout or the definition, unless `--allow-existing`. `--dry-run` prints cwd, permission mode, and model. A non-zero agent exit or timeout fails or retries the phase even when the eval is already green. `workdir: { mode: "worktree", base?, path?, branch? }` (default `"fresh"` = the strict guard above) accepts a clean non-empty git worktree that is not the running aflt package root or inside it; `aflt loop run --create-worktree` runs `git worktree add -b <branch> <path> <base>` for a missing `workdir.path` (never implicit; `--dry-run` only reports it) and `--dry-run` prints the `workdir:` inspection. Optional `protected: { paths: [globs], source?: "base", fromPhase?: "<id>", pathFromPhase?: { "<glob>": "<id>" } }` (`fromPhase` applies loop-level paths only to phases strictly after that id, including plan-next improve rounds; `pathFromPhase` gives a glob its own phase id, as eval-first loops do with `eval/fixtures/**` → `eval-spec` and `scripts/eval/**` → `eval`, and `fromPhase` covers globs without an entry; plus per-phase `protected.paths` additions) fails a phase outright — no fix attempts, history `loop.phase.protected_violation`, notify `protectedViolation: [paths]` — when the worker's diff against the phase's base commit (committed, staged, unstaged, untracked) matches a glob (`*`, `**`, `?`, exact paths or directory prefixes, relative to the loop cwd); needs a git cwd. Entries are evaluated in order, last match wins, and `!pattern` excludes (`["eval/**", "!eval/notes.md"]`); `eval/history.jsonl` is excluded by default unless listed exactly; the message names the matching pattern per path (`eval/score.mjs (matched eval/*.mjs)`). Budget-only edits to `.agentfleet/loop.json` (from `aflt loop budget` / dashboard Raise limit) do not trip a protected lock on `.agentfleet/**`. Optional loop-level `commitGate: { mode: "off"|"observe"|"enforce", trailer?: "Verified-by", requireTiers?: [...] }` (default off = unchanged) stamps `onPass: "commit"`/`"merge"` commits with `Verified-by: <eval summary, e.g. npm test 681/681 (1 skipped)>; <tier summaries>` (or `none`) and `Aflt-Loop: <loop> phase <id> attempt <n>, engine <e>[, model <m>]` trailers from `phaseState.verification[]` (`recordVerification(phaseState, { tier, ok, summary })`; the phase eval is recorded as tier `eval`). `observe` warns (history `loop.commit_gate.warning` + stderr) on a missing required tier or a tree still dirty after the commit but still commits; `enforce` refuses (phase fails, no fix attempt, history `loop.commit_gate.refused`) unless every `requireTiers` entry is recorded ok and the tree is clean afterward. Relative `promptFile` (and companion eval scripts like `improve-gate.js` / `seed-m0.js`) resolve against the definition file’s directory first, then the loop cwd. Examples: `examples/loops/hello-eval.json`, `examples/loops/plan-next.json`, `examples/loops/self-improve.json`, `examples/loops/hello-aflt/`, `examples/loops/hello-aflt-seeded/`. UI-saved definitions: `$AGENTFLEET_HOME/loops/definitions/<name>.json` (override with `config.json` `loop.definitionsDir` / `loop.dir` / `loopsDir`).

**hello-aflt quick start (Copilot work Mac):** from-scratch docs-only seed — no Grok Bot, no `AGENTFLEET_CURSOR_BIN`, no engine pin, no `/tmp` paths. `aflt loop` orchestrates; Copilot/Cursor are workers only:

```bash
mkdir tile-dungeon && cd tile-dungeon
/path/to/aflt/examples/loops/hello-aflt/install.sh
git init && git add -A && git commit -m "Seed hello-aflt"
aflt space create hello-aflt
export AGENTFLEET_ENGINE=copilot   # once; or: aflt engine copilot
# optional: export COPILOT_MODEL=auto  # when the account default model is unavailable
aflt --space hello-aflt loop run .agentfleet/loop.json
```

That run checks the seed (`seed-docs`), agent-builds M0 from `SPEC.md`, then M1–M4, M5a, and up to 3 plan-next improve rounds (`plannedPhaseGate: "none"`). Seeded M0 (non-default): `aflt loop run …/hello-aflt-seeded/hello-aflt.json`. To continue improve-only on a repo that already has M5a (distinct loop name `hello-aflt-improve`; pass `--allow-existing`):

```bash
cd /path/to/existing-game
aflt --space hello-aflt loop run /path/to/aflt/examples/loops/hello-aflt/hello-aflt-improve.json --allow-existing
```

To run that completed improve definition again in the same fleethome (fair second attempt; prefer over a new space):

```bash
aflt --space hello-aflt loop run /path/to/aflt/examples/loops/hello-aflt/hello-aflt-improve.json --fresh --allow-existing
```

Default hello-aflt is from-scratch (docs-only seed; agent writes M0 from `SPEC.md`): `examples/loops/hello-aflt/install.sh` or copy `examples/loops/hello-aflt/seed/.` into an empty folder, `git init`, commit, `aflt space create hello-aflt`, then `aflt --space hello-aflt loop run .agentfleet/loop.json` (or let `aflt init` record `space` and drop the flag). Seeded M0 (non-default): `aflt loop run …/hello-aflt-seeded/hello-aflt.json`. Review any run with `aflt making-of <loop>` (same space). Live-view and CLI walkthrough: [`docs/cli-quickstart-loops.md`](docs/cli-quickstart-loops.md). Hermetic smoke: `scripts/hello-aflt-smoke.sh` (do not run in CI unless requested).

Details: [`examples/loops/hello-aflt/README.md`](examples/loops/hello-aflt/README.md). Work-Mac Copilot live-test guide (validate → dry-run → `--fresh` live run, dashboard success signals, results template): [`docs/copilot-live-test.md`](docs/copilot-live-test.md).

**Loop root session:** `loop-<name>` (`kind: "loop"`, role `master`) only groups the phase sessions for History / Graph / usage. It has no engine chat — `aflt resume` / `run` / `send` refuse it; use `aflt loop status <name>` / `aflt making-of <name>`. Each phase session is a fresh headless engine run started by the runner.

**Plan-next (M4):** a phase with `type: "plan-next"` builds a planner prompt (goal, acceptance, recent history, status notes) and requires the engine to write JSON to `$AGENTFLEET_HOME/loops/<name>/plan-next.json`. `{ "done": true }` completes planning (loop finishes after remaining phases / optional `acceptanceEval`); `{ "phases": [ … ] }` validates and inserts phases **before** the plan-next sentinel (then continues, returning to plan-next later). Newly planned phases get `gate: "approve"` unless they set `gate` or the loop sets `plannedPhaseGate: "none"`. Cap growth with `budget.maxPhases`. When `goal` / `acceptance` are set, completion writes an acceptance-summary status note to memory.

**Background runners (PR 2 of the aflti redesign):** `aflt loop start`, `approve`, `retry`, `budget --resume`, and `resume --detach` all call `ensureLoopRunner` (`lib/loop-runner-ensure.js`): a live `runner.lock` means do nothing, otherwise a detached `aflt loop resume <name>` starts, logging to `<home>/logs/loop-<name>.log`. No dashboard is involved or required. `loop start` is idempotent and prints one line. `--no-run` records the signal without starting a runner.

**Unattended (M2 dashboard scheduler, off since PR 8):** loops run on their own background runner (`aflt loop start`). `aflt dashboard` is a viewer: it hosts no loop starter unless the deprecated `--run-loops` is passed (removed next release), in which case it picks up active loops (one runner per name; lock respected), resumes `running` loops with a dead lock on server start, and re-queues after a runner crash. Without it, nothing restarts a crashed runner on its own; `f` in `aflt --interactive` (or `aflt loop resume <name> --detach`) restarts it. Dashboard API: `GET /api/loops`, `GET /api/loops/:name`, `POST /api/loops/:name/{pause,resume,stop,approve,retry,budget,model}` (loopback + action token, same as archive/focus); resume/approve/retry/budget-with-resume then call `ensureLoopRunner`. CLI `pause` / API pause yield between steps (`status=paused`); CLI `resume` still runs in-process (`--detach` for a background runner).

**Dashboard UI (M3):** Loops view (with History / Graph) lists loops with live status via the existing SSE refresh; phase + step pipeline; eval output tails; links into History for the phase session; **Making of** button (`GET /making-of/<name>`, raw diffs at `/making-of/<name>/commit/<sha>`); start from a path under the allowed loops dirs; define/edit form (server validates with `validateDefinition`, writes only under the definitions dir — no arbitrary path writes). Approval checkpoints: phase `gate: "approve"` sets `status=waiting` and emits `loop.gate.waiting`; `POST /api/loops/:name/approve` / `aflt loop approve` releases it (`loop.gate.approved`). Also: `POST /api/loops` (save), `GET /api/loops/definitions`, `POST /api/loops/start`, `GET|POST /api/loops/:name/definition`.

**Service:** `aflt service install|uninstall|status [--port N] [--host H] [--print] [--json]` — macOS LaunchAgent `~/Library/LaunchAgents/dev.aflt.dashboard.plist` runs `aflt dashboard --serve` with KeepAlive; logs under `$AGENTFLEET_HOME/logs`. Named space uses `dev.aflt.dashboard.<space>.plist` (never overwrites the default). Default `--port` from space `config.json` when set. `--print` shows the plist without writing. Non-macOS prints a clear unsupported message (exit 1). Never call real `launchctl` from tests (inject a fake).

**Named spaces:** global `--space NAME` (any position), or a project `.agentfleet.json` `space`; nothing else selects a space (`AFLT_SPACE` in the environment is ignored, with a one-line note on a terminal and none under `--json`). `aflt --interactive` shows every named space and ignores `--space`. The fleet root `~/.agentfleet` holds `spaces/` and is not listed as a space. Session creators (`new`, `run`, `loop init`, `loop run`) and `service install` require a named space unless the project records `space` in `.agentfleet.json`. `aflt dashboard` (serving is the default; `--serve` is an alias) views every named space from one process (UI picker; APIs without `?space=` return `needsSpace`); `--space` / project space only preselect, and it never auto-picks a space. Common reads (`ls`, `timeline`, `orphans`, `children`, `inbox`, `export`, `sync`, `loop status`) use the read-side gate (`FLEET_SPACE_REQUIRED`) and list available spaces instead of printing an empty fleet root. When selected and `AGENTFLEET_HOME` is unset → `$HOME/.agentfleet/spaces/NAME`. Explicit non-default `AGENTFLEET_HOME` wins; pointing `AGENTFLEET_HOME` at `~/.agentfleet` is the fleet root and triggers the same refusal as unset for creators and gated reads (the dashboard shows the space picker instead). When both are set and conflict, aflt prints a clear warning and uses `AGENTFLEET_HOME` while still tracking the selected space name. `aflt space list|ls|create|current|remove|archive|retire|rehome` (`ls` is an alias; `--json` on each; list/current are named-only with `current: (none)` / JSON `current: null`; `remove` refuses non-empty without `--force`; prefer `archive`/`retire` over raw `remove --force` — [docs/how-to/retire-a-space.md](docs/how-to/retire-a-space.md)). New spaces get no `dashboard.port` in `config.json` — one `aflt dashboard` (default `127.0.0.1:8787`, or `--port N`) views every space via `?space=`; legacy `dashboard.port` values are still read. **`space rehome`** moves fleet artifacts between homes by `--group project|cwd|loop` (`--from root` means the fleet root, not a space; `--from default` is a deprecated alias for scripts when no space is named `default`); copy → verify → delete; manifest + `--undo`. New spaces also get notify off, isolated `memoryRepo`, and LaunchAgent `dev.aflt.dashboard.<space>`. `aflt doctor` warns when the fleet root mixes unrelated project/cwd families; `--strict` fails.

```bash
aflt space list|ls [--json]
aflt space create <name> [--json]
aflt space current [--json]
aflt space remove <name> [--force] [--json]
aflt space archive <name> [--project NAME] [--out DIR] [--include-engine|--no-engine] [--dry-run] [--json]
aflt space restore <zip> [--as NAME] [--overwrite] [--no-engine] [--dry-run] [--json]
aflt space retire <name> [--archive ZIP | --no-archive] [--apply] [--yes] [--json]
aflt space rehome --from root|--from NAME --group project|cwd|loop --to NAME [--dry-run] [--json]
 [--project NAME | --cwd PATH | --loop NAME]
aflt space rehome --undo MANIFEST [--dry-run] [--json]
```

Restore an archived space with `aflt space restore <zip>` or the live view's `R` (`lib/space-restore.js`: `restoreSpace`, `formatRestoreSummary`, `parseRestoreArgs`). It validates the zip and `MANIFEST.json` first, stages and checks before renaming into `spaces/<name>`, never merges, refuses an existing space unless `--overwrite` (old folder moved to `~/.agentfleet/restore-backups/`, only when nothing runs in it), refuses archives whose recorded runs are still alive, restores engine chats only to free, matching destinations (never from the manifest's absolute paths), and supports `--as NAME` (rewrites recorded paths) and `--dry-run`. Retire a space safely (stop live work yourself, then archive + checked delete): [docs/how-to/retire-a-space.md](docs/how-to/retire-a-space.md). The live view does the same with `S` (`lib/interactive/live/space-admin.js`: check, zip, check against the zip, then you type the space's name; it calls `archiveSpace` / `retireSpace` directly, stops nothing, and never passes `--no-archive`). `space remove --force` is a raw `rm -rf` of the space (including `<space>/memory`) with no session/dashboard/LaunchAgent checks; prefer `space retire`.

Opt-in notify events (same `notify` / `AFLT_NOTIFY_*` config): `loop.started`, `loop.phase.started`, `loop.phase.passed`, `loop.phase.failed`, `loop.completed`, `loop.failed`, `loop.stopped`, `loop.gate.waiting`, `loop.gate.approved`, `loop.engine.failover`, opt-in `loop.heartbeat`, and wake-dispatcher `message.wake` / `message.blocked` — payload fields: `event`, `sessionId`, `title`, `project`, `engine`, `cwd` (redacted), `exitStatus`, `timestamp`, `summary` (redacted), `loop`, `phaseId`, `attempt`. Heartbeat interval: `config.json` `loop.heartbeatSeconds` (or `notify.loopHeartbeatSeconds`) / `AFLT_LOOP_HEARTBEAT_SECONDS` (default off / 0). To wake a Grok Bot on loop progress, point `notify.url` / `AFLT_NOTIFY_URL` at that bot’s webhook/routine ingest URL (optional `notify.key` / `AFLT_NOTIFY_KEY`); the loop never needs the bot to continue. Memory: appends `<project>/_aflt/loop-timeline.jsonl` and writes a status note per phase result when `memoryRepo` is configured; no-op otherwise.

### Master / worker orchestration

```bash
aflt master --goal TEXT [--engine cursor|copilot|opencode] [--cwd DIR] [--title T] [--model X]
            [--project NAME] [--worker-engine copilot|cursor|opencode] [--headless] [--timeout SEC]
            [--force] [--messaging|--no-messaging] [--no-docs]
            [--dry-run] [--json]
# Initial prompt is templates/orchestrator.md. Default: interactive via Herdr.
# --headless uses aflt run machinery (workerStatus tracked).
# Successful headless exit may run aflt docs if the project has {"docs": true}.

aflt spawn --parent <id|title> --prompt TEXT [--engine cursor|copilot|opencode] [--cwd DIR]
           [--project NAME] [--title T] [--task TEXT] [--model X] [--timeout SEC]
           [--force] [--interactive] [--detach]
           [--messaging|--no-messaging] [--dry-run] [--json]
# Headless by default. --interactive launches via Herdr.
# --detach (headless only): return immediately; a supervisor records exit/handoff.
# Messaging-enabled masters pass messaging:true to workers unless --no-messaging.
# Workers inherit the master's project unless --project is set.

aflt children [<id|title>] [--json] [--all]
# No arg: resolve master from AGENTFLEET_ID / AGENTFLEET_PARENT, or summarize all masters.
# --all includes lifecycle-done masters in the summary.

aflt wait [<id|title>...] [--parent <master>] [--any] [--timeout SEC] [--interval SEC]
          [--send-grace SEC] [--docs] [--json]
# Block until listed workers reach done|failed|stopped|waiting.
# Explicit ids/titles win over --parent. No ids: --parent children, else
# children of AGENTFLEET_ID (master) or AGENTFLEET_PARENT.
# --docs: after exit 0, run aflt docs once for the master's project (errors if no master).

aflt result <id|title> [--path] [--json] [--require-fresh]
# Print the worker handoff file. If missing: stderr note + last ~40 lines of the run log; exit 1.
# --require-fresh exits 1 if the file is stale (mtime not after runStartedAt / resultMtimeAtStart).

aflt tail <id|title> [-n N] [-f]
# Last N lines of the run log (or hc read for live Herdr). -f follows until the worker leaves running.

aflt send <id|title> "text" [--timeout SEC] [--force] [--json]
# Interactive: hc send (records lastSendAt; workerStatus=running).
# Headless (not running): continue the same chat with a short handoff reminder.
# Refuses if a headless runPid is still live.

aflt stop <id|title> | aflt stop --all-children <master> [--json]
# SIGTERM process group / hc interrupt+kill.
# Exact id/title preferred. TTY + fuzzy candidates → confirm/pick; agents use exact ids.
```

`workerStatus`: `queued` | `running` | `waiting` | `done` | `failed` | `stopped`.

`aflt wait` exit precedence: timeout → failed/stopped → waiting → ok.

HANDOFF column on listings: `yes` / `af` (af-fallback from stdout) / `stale` / `no`.

### Resume, adopt, cwd

```bash
aflt resume <title|id> [--via herdr|plain] [--here] [--open|--no-open]
                       [--prompt "..."] [--force] [--dry-run] [--no-herdr-app]
# Default: Herdr when hc is on PATH (prints Attach: hc attach <name>).
# Shell-only live tab (agent stopped after reboot/--keep): relaunches into that tab
# via hc send (no new terminal). --here / --via plain: this terminal.
# --open: new iTerm2 tab running hc attach (default in an iTerm TTY; --no-open disables).
# --force: Copilot --allow-all-tools only (Cursor unchanged).
# --no-herdr-app: skip herdr.space / herdr.tab labels.

aflt resume | aflt resume -i | aflt pick     # TTY multi-select; resume via Herdr

aflt resume --all [--tag T] [--via tmux|iterm2|wezterm|herdr|plain]
                  [--open|--no-open] [--force] [--dry-run] [--no-herdr-app]

aflt adopt <title|id ...> | aflt adopt --all [--dry-run] [--json]
# Move live af Herdr panes into session-group spaces (park→label→keep when needed),
# then rename space (group title) and tab (session title). App must be open to move panes.

aflt cwd <title|id> [path] [--dry-run] [--json]
aflt set-cwd <title|id> [path] [--dry-run] [--json]   # alias
# Show or change a session's folder. Path must exist; refreshes branch.
```

### Remove and metadata

```bash
aflt archive <title|id> [--with-children] [--force] [--dry-run] [--json]   # DEPRECATED
aflt unarchive <title|id> [--with-children] [--dry-run] [--json]           # DEPRECATED
# Prints deprecation (stderr or --json deprecated). Soft-hide registry flag only — not a zip.
# Prefer: space rehome → space archive → space retire, or purge. Migrate: space rehome --archived --to <target>.
# --with-children includes descendants. Refuses running/waiting unless --force.

aflt rm <title|id> [<title|id>...] [--keep-files] [--force] [--dry-run]
# Exact id/title preferred; TTY may confirm/pick fuzzy matches (agents: use exact ids).
# Multiple ids: resolve all first; cancel/fail before removing any. Removes the session
# and af-owned files under $AGENTFLEET_HOME (results/, plans/). Never deletes runs/<id>/.
# Clears parent on remaining children. --keep-files: registry row only (keeps handoffs/logs).
# Refuses if running/waiting unless --force (does not stop the process).

aflt rm --children <master> [--with-master] [--keep-files] [--force] [--dry-run]
# Master resolution matches rm/stop (TTY picker when no exact match). --with-master
# also removes the master.

aflt rm --purge <title|id>…           # synonym for aflt purge
aflt purge <title|id>... [--with-children] [--apply] [--force] [--yes] [--json]
           [--no-engine|--aflt-only] [--engine-only] [--no-transcripts]
# Full delete: registry + runs/<id>/ + results/plans + master messages log +
# engine Copilot/Cursor chat dir when mapping is certain. Dry-run by default;
# --apply mutates. Never touches Herdr. Refuses busy unless --force.
# --yes skips typed confirm (required for non-TTY / agent apply).

aflt orphans [--days N] [--engine cursor|copilot|opencode|all] [--category C]... [--json]
           [--allow-uncertain-engine] [--include-interactive]
aflt orphans --purge --ids id,… [--apply] [--yes] [--force] [--json]
           [--days N] [--allow-uncertain-engine]
# Scan orphan/stale artifacts (default non-destructive). --purge requires --ids
# selection; never auto-kills herdr-orphan-pane. Dry-run unless --apply.

aflt rename <title|id> "<new title>"
aflt note <title|id> "<text>"
aflt done <title|id>                  # set lifecycle status to done
aflt export [file]                    # registry JSON (default: stdout)
aflt import-file <file>               # merge sessions from a backup
```

### Engine default

New-session precedence: **`--engine` → `AGENTFLEET_ENGINE` → `~/.agentfleet/config.json` `defaultEngine` → builtin `cursor`**. Existing sessions always keep their recorded `engine`.

```bash
aflt engine                 # print default + source
aflt engine cursor|copilot|opencode  # persist defaultEngine
aflt cursor | aflt copilot | aflt opencode  # aliases
```

### Messaging (opt-in)

Off by default. Enable with `aflt msg enable <session>`, `--messaging` on `new`/`run`/`master`/`spawn`, or project `.agentfleet.json` `{"messaging": true}` (ancestor walk to the git root). Session `messaging: false` overrides the project. Messaging-enabled masters pass `messaging: true` to workers unless `--no-messaging`. **Both sender and recipient must be opted in** (explicit `messaging: false` always wins). Team aliases (`master` / `all-siblings`) stay team-scoped; direct targets use **exact id or unique exact title** (ambiguous rejected) and may be cross-session DMs. Channel targets are `channel:<name>` or `#<name>` after an explicit join. Messages are durable context only — they do not inject prompts, change lifecycle/role/parent/project, or grant permissions. `delivery` is `held` (default; read at the next turn; does not resume anyone) or `wake` (a request for `aflt msg dispatch` to resume the recipient). Sending a message does not resume anyone by itself. A `kind: "loop"` container is not a recipient (direct / `master` error; channel join refused; an existing channel member is skipped). Status: `queued` → `read` → `completed`. Library: `messages.sendDirectMessage(from, to, body, meta)` (`meta.delivery`) and `messages.listPendingWakes(sessions)` (queued wakes; does not resume). `lib/dispatch.js` `runDispatch` performs the resume. Turn-capture → Doc Bot still uses `emitTurnCaptured` / `notifyDocBot` and stays `held` unless a caller sets `delivery`.

```bash
aflt msg <to> <text...> [--type T] [--reply <msgId>] [--from S]
        [--delivery held|wake] [--wake|--held] [--json] [--dry-run]
# <to> = exact id | unique exact title | master | all-siblings | channel:<name> | #<name>
# With --reply and no <to>, defaults to= the reply sender.
# Types: question | answer | note (default) | blocked
# Default delivery is held (does not resume anyone). --wake records delivery=wake.
# Nothing is resumed until `aflt msg dispatch`. enable|disable|role|channel|team|dispatch
# are subcommands; message those titles by id.

aflt msg dispatch [--watch] [--passes N] [--interval SEC] [--max N]
        [--timeout SEC] [--no-allow-all] [--dry-run] [--json]
# One-shot unless --watch (reloads session list each pass); exit 1 if any launch failed.
# --dry-run --watch runs one pass unless --passes is set.
# Resumes each session with unread wakes (engine/chatId/cwd). Digest includes wakes
# and held messages inside an untrusted-text block (context only, not permission).
# Skips a live headless runPid and loop containers; archived/messaging-off on reload.
# Interactive sessions (no runPid) can get a second engine — do not dispatch while
# you drive them by hand, or disable messaging. Trust: any messaging-enabled peer can
# post a wake; stored allowAll applies unless --no-allow-all.
# Coalesces wakes per session. kind:dispatch receipts prevent repeat resumes.
# Defaults: debounce 90s, backoff 60s (doubles, cap 15m), 5 resumes per pass,
# 6 resumes per session per hour, 3 attempts, launch timeout 180s, watch interval
# 15s, watch stops after 30 resumes. Override with AFLT_DISPATCH_* (seconds) or flags.
# OpenCode has no permission flag. --dry-run prints argv and writes nothing.

aflt msg enable|disable <session> [--role NAME] [--json] [--dry-run]
# enable --role NAME sets agentRole while enabling. --role is not valid on disable.

aflt msg role <session> [<name>] [--clear] [--json] [--dry-run]
# agentRole label (planner, reviewer, …). Does not change orchestration role.

aflt msg channel join|leave <name> [--session S] [--json] [--dry-run]
aflt msg channel ls [<name>] [--json]
# Explicit membership on session.channels. join requires messaging.
# Log: messages/ch__<name>.jsonl (same lock, rate limit, thread limit).

aflt msg team [<session>] [--json]
# Master + workers with role, agentRole, and channels.

aflt inbox [<session>] [--unread] [--status queued|read|completed]
           [--delivery held|wake] [--mark-read|--mark-complete] [--as <session>] [--json]
# Default session: --as, else AGENTFLEET_SESSION / AGENTFLEET_ID.
# Rows include delivery (missing on old records → held).
# --unread --delivery wake lists wakes. `aflt msg dispatch` is what resumes them.
# A delivered wake stays unread until the agent marks it; dispatch will not resume it again.
# Plain-shell viewing is read-only. --mark-read / --mark-complete with no actor
# exit 1 (pass --as <session> or set AGENTFLEET_SESSION). The actor must be
# that inbox's session; marking someone else's inbox is refused.

aflt thread <msgId|master> [--json]
```

Limits: `AGENTFLEET_MSG_MAX_THREAD` (default 6), `AGENTFLEET_MSG_RATE` (default 10 per 60s), per sender per log (team, DM, or channel).

From a non-af shell you must pass `--from <session>` to send. Inside an af-launched session, identity comes from `AGENTFLEET_SESSION` / `AGENTFLEET_ID`. Channel join/leave/team use `--session` or that same env identity when the session is not positional; with neither they error instead of no-op'ing.

**Agent role vs orchestration role:** `session.role` stays `master` | `worker` | `docs`. `session.agentRole` is the coordination name (`aflt msg role` / `msg enable --role`). MCP `list_team` and `aflt msg team` show both. Names are `[a-z][a-z0-9-]{0,31}` and cannot be `master`, `worker`, `docs`, or `all-siblings`.

**Channels:** membership is the `channels` array on the session (not a side file). Sender must be a member. Other messaging-enabled members receive one JSONL record (`scope: "channel"`, `to: "channel:<name>"`). Messaging-off members are skipped. The sender's own post is not in their inbox. `leave` drops that log from the session's inbox; the file remains for members still in the channel. Names: `[a-z0-9][a-z0-9_-]{0,63}` (lowercased); `master` and `all-siblings` are reserved.

**Doc Bot inbox:** enable messaging on `doc-bot` (or legacy `memory-doc`); poll `aflt inbox` / MCP `read_inbox` when idle; mark handled with `--mark-complete`. Checkpoints and turns enqueue under `doc-bot-pending.json` and flush as one batched message **after** a dated note is written (`aflt docs notify flush`); ack with `aflt docs notify ack`. Messaging optional (context only; never interrupts busy agents). Doc Bot sends stay `held` unless the caller passes `delivery`.

### MCP server

```bash
aflt mcp
# Stdio MCP server. Tools (post_message, read_inbox, list_team) are advertised
# only when messaging is enabled for the inherited identity. Server name: af.
# post_message: exact id/title, master/all-siblings, or channel:<name> / #<name>.
# delivery held|wake (default held; wake is recorded, not a resume).
# read_inbox: status queued|read|completed; delivery held|wake; rows include
# delivery. optional mark_complete. Unread wakes: unread_only + delivery wake.
# list_team: orchestration role, agentRole, channels.

aflt mcp install --engine copilot|cursor [--write] [--project] [--cwd DIR]
                 [--dry-run] [--json]
# Print or merge MCP config (backs up first).
# Copilot + --write → ~/.copilot/mcp-config.json
# Cursor + --write → ~/.cursor/mcp.json (user)
# Cursor + --project → <cwd>/.cursor/mcp.json  (preferred)
```

Typical agent/project setup:

```bash
aflt mcp install --engine copilot                 # preview
aflt mcp install --engine copilot --write         # merge user Copilot config
aflt mcp install --engine cursor --project --cwd "$PWD"
```

Cursor install writes `"${env:AGENTFLEET_SESSION}"` (and related) so `cursor-agent` forwards identity into the MCP child (Cursor does not inherit process env into MCP servers). Messaging-enabled Copilot runs get `--additional-mcp-config` + `--allow-tool=af` per launch (no `~/.copilot` write on launch). Cursor launches get `--approve-mcps` when an `af` server is present in project/user `mcp.json`. If an older Cursor `af` entry lacks the `${env:…}` mapping, re-run install (`aflt doctor` flags `mcp_cursor`).

### Documentarian (opt-in)

Off by default. Enable with `.agentfleet.json` `{"docs": true}`.

```bash
aflt docs [<project dir>] [--since <commit>] [--engine cursor|copilot|opencode] [--model X]
          [--force|--no-force] [--anyway] [--dry-run] [--json]
aflt docs --status [--json] [--all] [<dir>...]
```

- One headless worker (`role=docs`, title `docs-<folder>`, reused). Template: `templates/documentarian.md`.
- Force/write is **on by default** (Cursor `--force` / Copilot `--allow-all-tools`); opt out with `--no-force` or `{"docsForce": false}`.
- `--anyway` runs once without enabling docs in config.
- Updates **only** configured docs paths. Warns on non-doc edits (including a new `CHANGELOG.md` when not allowed); does not revert.
- Optional `.agentfleet.json` `docsInstructions`: file path(s) (string or array; `~` / repo-relative / absolute) injected into the prompt as project-specific instructions; edit restriction still applies. Missing/unreadable files warn + skip; size caps apply. Dry-run/`--json` report used and skipped files.
- Prompt may include a compact **Session timeline since last docs run** (same builder as `aflt timeline`, cap ~8KB with `[truncated]` marker). Dry-run/`--json` report `timelineBytes` (0 when skipped).
- **`aflt docs --status`:** read-only status (no engine, no registry/state writes). Default cwd; `--all` adds distinct registry project dirs. Reports `needsDocs` (`docsEnabled && (no lastRun || commitsSince>0 || unknown lastCommit)`); also `skip` / `skipReason` / `skipFiles` and `ready`; when `agentDocs` is enabled, includes checkpoint missing/overdue (age is status only, not progress). **Doc Bot rule:** skip repos with uncommitted docs edits — any dirty `docsPaths` file (`.DS_Store` ignored) sets `skip: true`, `skipReason: "dirty-docs"`; `needsDocs` is unchanged. Only run `aflt docs` on projects where `ready` (`needsDocs && !skip`) is true. `aflt docs` itself does not check this. Exit 0 even when `needsDocs` is true.
- Auto-runs once after a successful headless master (`aflt master --headless` or `aflt run` on `role=master`) when docs are enabled; skip with `--no-docs`. Docs failure → WARNING + JSON `docs:{ok:false}` but the master exit stays 0. `aflt wait --docs` is the same after wait exit 0, and **errors** if no master can be resolved. Guard: `docsTriggeredRunId` (once per master run).

### Agent documentation + checkpoints (opt-in, issue #3)

Off by default. Enable with `.agentfleet.json` `{"agentDocs": true}` (optional `docCheckpointHours`, default 4). Fleet knobs in `config.json` `"agentDocs"`: `boundaries` (default `turn-complete`, `run-exit`), `requireNote` (default true), `retryMax` / `retryBackoffMinutes`, `batchNotify`.

```bash
aflt docs checkpoint request|complete [<dir>] [--project NAME] [--reason T] [--note PATH] [--json]
aflt docs notify flush|ack|status|retry [--project NAME] [--id ID] [--json]
aflt docs --status --json
```

- Templates: `templates/DOCUMENTATION-PROCESS.md` (shared; also copied by `aflt memory init` when missing) and `templates/AGENT-DOCS.md` (copy into the project root).
- On launch/resume (`new` / `resume` / `run` / Herdr backends) for **Cursor and Copilot**: when enabled, sets `AFLT_PROJECT`, `AFLT_MEMORY_REPO`, `AFLT_DOCS_PROCESS`, `AFLT_AGENT_DOCS`, `AFLT_AGENTS_MD` and may prepend a short preamble. Existing `AGENTS.md` instructions are preserved (pointed at, not replaced). Works with no memory repo; missing required memory is reported (`AFLT_MEMORY_MISSING=1` + WARNING).
- Checkpoints live under `$AGENTFLEET_HOME/doc-checkpoints/`. **Cadence:** request only at safe boundaries (turn complete / run exit); never while busy; elapsed time alone is not a request trigger. Progress is **requested → completed** only; overdue/retry use age for labels only. **Ack:** `complete` requires a dated live note under memory `status-notes/` (not `archive/`). **Retry:** bounded backoff via `processCheckpointRetries` / `aflt docs notify retry`. Dashboard / docs status / `aflt doctor` expose checkpoint + `docBotQueue` state.
- Archive convention: live status notes ignore `status-notes/archive/`; reporting may label archived counts; **aflt never auto-moves or deletes documents**.
- **Batched Doc Bot:** pending items in `doc-bot-pending.json`; notes written before notify; one message per batch; ack after Doc Bot reports notes written. Messaging optional (context, not permissions). Do not reimplement Copilot completion capture (`aflt dashboard --capture-completions` / `lib/task-completions.js`) — that is a separate opt-in note writer. Interactive Gantt history uses `lib/turns.js` → `runs/<id>/turns.jsonl` (always local): Copilot pairs `user.message` with the final `assistant.message` of each completed agent loop (and merges `session.task_complete` when present, always attaching the most recent preceding user prompt; mid-turn steering joins onto the open loop; backfill patches rows missing a prompt); Cursor uses a unique transcript when mapped. `turns.emitTurnCaptured` enqueues turns for the batch path (never wakes agents). History Gantt markers stay on the producing session row only (project rows do not roll up children).

### Doctor and Herdr helpers

```bash
aflt setup [--apply] [--json] [--herdr] [--memory <path>] [--force]
# Machine setup preview (default) or apply; never edits shell rc / sessions
aflt doctor [--json]                 # read-only environment checks (notify + DOC-AGENT + agent_docs; never prints key)
aflt doctor --strict [--notify] [--port N] [--loop <file>] [--json]
# Preflight: engine CLIs on PATH (+ ~/.local/bin hint), sign-in probe (cursor: `cursor-agent status`;
# copilot/opencode: "unknown (no probe)" warning), notify config (--notify = live round trip),
# free-port test-bind (--port N; default 8787 only reported), --loop inspects the workdir + engine CLIs.
# Checks carry status ok|warn|fail; exit 1 only when a check fails.
aflt notify test [--json]            # sample notify webhook POST (requires url config/env)
aflt which-backend                   # auto-detected resume --all backend
aflt herdr-templates [--force] [--dry-run]
# Install only Cursor/Copilot/OpenCode Herdr templates into ~/.config/herdr-core/templates
# (DOC-AGENT.md, documentarian.md, orchestrator.md stay in the package for aflt)

aflt herdr-app install [--copy] [--force] [--dry-run]
# Symlink (default) or copy the af-sessions panel + af layout into
# ~/.config/herdr-app (or $HERDR_APP_HOME)

aflt herdr-app status
```

---

## Engines, permissions, and handoffs

| | Cursor | Copilot | OpenCode |
|---|--------|---------|----------|
| Binary | `cursor-agent` / `agent` (`AGENTFLEET_CURSOR_BIN`) | `copilot` (`AGENTFLEET_COPILOT_BIN`) | `opencode` (`AGENTFLEET_OPENCODE_BIN`) |
| Session id | `create-chat` UUID; resume `--resume` | Local UUID; `--session-id=` (create-or-resume; do **not** use `--resume=` for a fresh id) | `ses_*` via short-lived `opencode serve` + `POST /session`; resume `--session` |
| Workspace | `--workspace` / `--trust` (default on; `--no-trust` keeps the dialog) | `-C <cwd>` | spawn `cwd` (OpenCode project directory) |
| Headless | `-p`, `--output-format`, `--mode ask\|plan`, `--force` | `-p`, `--output-format`; `--force` → `--allow-all-tools` | `opencode run [--format json] [--session]`; `--force` currently a no-op (no stable permission-grant flag) |
| Interactive `--force` | Unchanged for Cursor on `new`/`resume` | `--allow-all-tools` | Currently a no-op (same as Cursor interactive) |
| Pre-approved (`allowAll`) | `--force` on every launch | `--allow-all` on every launch | Ignored (no stable flag) |
| Import / turns | Scan `~/.cursor/chats/` + agent transcripts | `~/.copilot/session-state/` events.jsonl | Read-only `~/.local/share/opencode/opencode.db` (`AGENTFLEET_OPENCODE_HOME`) |
| Completion signal (interactive) | No OSC 7501 — `aflt wait` cannot detect turn-complete while the engine is live | OSC 7501 via Herdr (`idle` / `working` / `done` / `blocked` / `error`) | Same as Cursor interactive (no OSC assumed); Herdr template still available |

OpenCode Herdr template remains installable via `aflt herdr-templates` (`opencode.md`).

**Handoffs:** workers should write `$AGENTFLEET_RESULT` (default `$AGENTFLEET_HOME/results/<id>.md`) with Summary, Files changed, and Open questions. After a successful **headless** run, if the file is missing or stale, `aflt` may write an **af-fallback** from stdout. There is no automatic fallback for interactive runs. Freshness: the file is fresh iff it exists and `mtime` is after `runStartedAt` or `resultMtimeAtStart`. `aflt result --require-fresh` exits 1 if stale.

**Copilot write grant without `--force`:** `aflt` passes `--add-dir` for results/plans and pre-approves the handoff/plan via `--allow-tool=write(…)`. Loop `plan-next` also gets a scoped write grant to its own `$AGENTFLEET_HOME/loops/<name>/plan-next.json` (and only that path). New folders may still show a trust prompt — `aflt send <id> "1"`.

**Cursor `--force`:** allows tool/command approval. Workspace trust is `--trust` (passed by default). Without `--force`, Cursor may not write the handoff; `aflt` will fall back from final stdout on headless success.

Cost hint from the orchestrator template: Copilot for routine/mechanical work; Cursor for hard or multi-file reasoning. Max 2 retries per task on failure, with a better prompt.

Engine × mode details (liveness, `aflt wait` outcomes, shell-only tabs): [docs/CAPABILITIES.md](docs/CAPABILITIES.md).

---

## Registry and configuration

Home: **the space folder** (`~/.agentfleet/spaces/<name>`; aflt sets `AGENTFLEET_HOME` itself for the processes it starts). Override the registry file with **`AGENTFLEET_REGISTRY`**.

| Path | Role |
|------|------|
| `sessions.json` | Atomic registry (temp + rename; cross-process `.lock` for RMW). Mode `0600`. |
| `config.json` | Fleet defaults (`defaultEngine`, optional `memoryRepo`, `project`, `notify`, `repositories` checkout map) |
| `runs/<id>/` | Captured headless stdout + interactive `turns.jsonl` / `turns-index.json` |
| `results/` | Worker/master handoffs (`$AGENTFLEET_RESULT`) |
| `plans/` | Master plans (`$AGENTFLEET_PLAN`) |
| `messages/<masterId>.jsonl` | Team message log |
| `messages/dm__<idA>__<idB>.jsonl` | Cross-session direct-message log (sorted ids) |
| `docs/<hash>.json` | Documentarian since-tracking (`lastCommit`) |
| `doc-checkpoints/<project>.json` | Opt-in agentDocs checkpoint request/complete state |
| `doc-bot-pending.json` | Batched Doc Bot pending items + batch ack records |
| `loops/<name>/` | `aflt loop` state (`state.json`) + `runner.lock` (+ definition snapshot) |

Each session stores identity (`id`, `title`, `chatId`, `cwd`, `branch`, `model`, `engine`), optional `project`, lifecycle `status` (`active` | `paused` | `done`), `tags` / `notes` / `prompt`, optional `herdr` evidence from `aflt sync`, and orchestration fields (`parent`, `role`, `task`, `result`, `workerStatus`, run pid metadata, `messaging`, …). Optional `agentRole` is a messaging coordination label (not `role`). Optional `channels` is the list of named message channels the session has joined.

**Project name (`session.project`):** optional string for grouping. **Projects never require git** — one-off agents in `/tmp` or `$HOME` can share a name. Legacy alias map (`lib/project.js` `PROJECT_ALIASES` / `canonicalProjectName`): `af` → `aflt` for grouping, live dashboard hubs, and memory sync/dashboard folders (registry `project` is not rewritten; existing `af/` memory folders are left alone).

**New sessions** store the resolved name (`--project` on `new`/`add`/`run`/`master`/`spawn`/import). Precedence: `--project` → parent/master project → `AFLT_PROJECT` → source `.agentfleet.json` `"project"` / `"projectId"` → `$AGENTFLEET_HOME/config.json` `"project"` → **unambiguous** project↔repo mapping inference (memory `<project>/.agentfleet.json` + local `config.repositories`; skip when ambiguous or no memory repo) → git-root basename → cwd basename, except `$HOME` / `os.tmpdir()` (+ realpath) / `/tmp` / `/private/tmp` → `"adhoc"`. Workers inherit the master's project (unless `--project` overrides); docs sessions inherit when triggered from a master (and set `parent` when that path runs). Assigned identity stays separate from cwd; unavailable checkouts are reported (`aflt projects`), not invented.

**Existing rows** without `project`: derive at read time with cwd-based rules only (source `.agentfleet.json` → unambiguous mapping inference → git basename → cwd basename/`adhoc`) — never env/global config, and **never rewrite** the registry to backfill. Helper: `lib/project.js` + `lib/project-meta.js` (git-root lookups cached per command; missing cwd must not throw). Schema: [docs/PROJECT-REPO-METADATA.md](docs/PROJECT-REPO-METADATA.md).

### Project: source `.agentfleet.json`

Resolved by walking cwd → ancestors until the git root (or filesystem root). Optional launch default only — references the project id, does not store checkout paths.

```json
{
 "project": "my-app",
 "messaging": true,
 "docs": true,
 "docsPaths": ["README.md", "docs/"],
 "docsInstructions": ["docs/DOCS_STYLE.md"],
 "docsEngine": "cursor",
 "docsForce": false,
 "agentDocs": true,
 "docCheckpointHours": 4
}
```

| Key | Meaning |
|-----|---------|
| `project` / `projectId` | optional create-time default project id (stored on new rows when `--project` is omitted); `projectId` synonym |
| `messaging` | `true` to opt in for sessions in this project (session `messaging: false` wins) |
| `docs` | `true` to enable the documentarian |
| `docsPaths` | default `README.md` + `docs/` (+ `CHANGELOG.md` only if it already exists) |
| `docsInstructions` | optional file path(s) injected into the documentarian prompt (`~` / repo-relative / absolute; still only edit `docsPaths`) |
| `docsEngine` | `cursor` \| `copilot` |
| `docsForce` | `false` to opt out of the default write grant |
| `agentDocs` | `true` to deliver docs-process / AGENT-DOCS paths on launch and track checkpoints |
| `docCheckpointHours` | overdue threshold hours for status/dashboard only (default 4; not a progress metric) |

### Memory project metadata: `<memoryRepo>/<project>/.agentfleet.json`

Portable mappings (many-to-many projects↔repos). Template: `templates/project-agentfleet.example.json`.

```json
{
  "id": "my-app",
  "name": "My App",
  "repositories": [
    { "remote": "github.com/example/my-app", "locations": ["."] },
    { "remote": "github.com/example/monorepo", "locations": ["packages/my-app"] }
  ],
  "relationships": [{ "type": "related", "project": "my-app-docs" }]
}
```

### Fleet: `~/.agentfleet/config.json`

```json
{
  "defaultEngine": "cursor",
  "allowAll": false,
  "project": "ops",
  "memoryRepo": "/path/to/aflt-memory",
  "memoryActiveDays": 14,
  "agentDocs": {
    "boundaries": ["turn-complete", "run-exit"],
    "requireNote": true,
    "retryMax": 3,
    "retryBackoffMinutes": [30, 120, 360],
    "batchNotify": true
  },
  "notify": {
    "url": "https://hooks.example.com/aflt",
    "key": "optional-secret",
    "header": "Authorization"
  },
  "repositories": {
    "github.com/example/my-app": { "path": "~/github/example/my-app" }
  }
}
```

Optional `"project"` is a create-time default when `--project` / `AFLT_PROJECT` / source `.agentfleet.json` are unset (useful for non-repo agent groups). Optional `"memoryRepo"` comes from `aflt memory init` (override with `AFLT_MEMORY_REPO`). Optional `"memoryActiveDays"` sets the Active/Dormant threshold for root `DASHBOARD.md` (positive integer; overridden by `--active-days`; default 14). Optional `"repositories"` maps normalized remotes → machine-local checkout paths (not portable; inspect with `aflt projects`). Optional `"agentDocs"` configures checkpoint cadence / note ack / retry / Doc Bot batching for projects that opt in via `.agentfleet.json` `{"agentDocs": true}` (`aflt doctor` reports the resolved knobs + pending queue).

Optional `"usage"` (`{ "cursorOwnModels": [...], "otherModels": [...], "mode": "extend"|"replace" }`) edits the model-name patterns `aflt usage` uses to flag non-Cursor models run through Cursor (extend adds to the built-ins, replace swaps each given list; bad entries ignored; read from this file only).

Optional `"notify"` (or `AFLT_NOTIFY_URL` / `AFLT_NOTIFY_KEY` / `AFLT_NOTIFY_HEADER`) enables fire-and-forget webhook POSTs on headless run completion/failure (`run.completed` / `run.failed`), interactive turn capture (`turn.captured` via `emitTurnCaptured`), and `aflt loop` lifecycle (`loop.started` / `loop.phase.*` / `loop.completed` / `loop.failed` / `loop.stopped` / `loop.gate.waiting` / `loop.gate.approved` / opt-in `loop.heartbeat`). Off unless a URL is set. Default auth header is `Authorization: Bearer <key>`; a custom `header` / `AFLT_NOTIFY_HEADER` sends the raw key. Bodies include event, session id, title, project, engine, redacted cwd, exit status, timestamp, and a short redacted summary (reuses `memory.redactSensitive`; never include secrets). Short timeout; failures log to stderr and never break the run. Headless `aflt run` awaits the webhook before exit; pending `turn.captured` posts are flushed on CLI shutdown. `aflt notify test` sends a sample event; `aflt doctor` reports notify status without printing the key.

---

## Herdr integration

Requires **herdr-core** (`hc` on PATH or `AGENTFLEET_HC_BIN`) and optionally the **Herdr desktop app**.

- Interactive launches (`aflt new`, `aflt resume`, `aflt master`, `aflt spawn --interactive`) default to Herdr when `hc` is on PATH.
- Labels: `af_id=<id>`, `title=…`, and (by default) `--keep` + `herdr.space` / `herdr.tab` so the app shows one **space per session group** (workers join the master) and one **tab per session**. Renames set Agents list titles. Opt out of labels: `--no-herdr-app` or `AGENTFLEET_HERDR_APP=0`. Skip renames only: `AGENTFLEET_HERDR_NAMES=0`.
- **`aflt adopt`** moves already-live panes into the right space. The app should be open to move panes.
- After reboot, `--keep` terminals come back as a login shell (`HERDR=shell`). `aflt resume` relaunches the engine **into the existing tab**. Prefer herdr-core ≥ 0.1.20 (`aflt doctor` warns when older). Shell-only (live tab, agent stopped) is `workerStatus=stopped` for `aflt wait` (exit 1) — fix with `aflt resume <id>`.
- Panel: `aflt herdr-app install` then `herdr-app do layout.switch --name af`. Panel clicks focus / adopt / resume. **aflt sessions** header space picker lists named spaces from `aflt space ls --json` (scrollable; no “default”; auto-selects the first when nothing valid is remembered) and passes `--space <name>` to `ls` / `resume` / `adopt` (persists in the mod's `localStorage`).
- `resume --all` backends: `tmux` | `iterm2` (macOS) | `wezterm` | `herdr` | `plain`. Auto-detect: `AGENTFLEET_VIA` → inside Herdr → tmux → `TERM_PROGRAM` → … → plain. `aflt which-backend` prints the choice.

---

## Environment variables

Set by the caller or the environment:

| Variable | Purpose |
|----------|---------|
| `AGENTFLEET_HOME` | **Internal.** Set by aflt for child processes (loop runner, workers, MCP server, interactive actions, making-of) and by tests for throwaway homes; don't set it yourself. Pick a space with `--space` or the project's `.agentfleet.json`. An explicit value still wins for the directory. Set in an interactive shell without the marker it earns a warning, an `aflt doctor` `env/AGENTFLEET_HOME` warning, and blocks `space retire`. |
| `AFLT_HOME_INTERNAL` | **Internal.** `1` marks an `AGENTFLEET_HOME` that aflt set itself; every place aflt sets the variable sets this too, and it reaches grandchildren. Don't set it yourself. |
| `AGENTFLEET_REGISTRY` | Override `sessions.json` path |
| `AGENTFLEET_ENGINE` | Default engine for **new** sessions |
| `AFLT_PROJECT` | Default project name for **new** sessions (after `--project` / parent; before `.agentfleet.json` / config.json / basename). Projects need no git. Also set on launch when `agentDocs` is enabled. |
| `AFLT_ALLOW_ALL` | `1`/`0`: default pre-approval for sessions without a stored `allowAll` (beats `config.json` `allowAll`; session `--allow-all` / `--no-allow-all` wins) |
| `AFLT_MEMORY_REPO` | Override project-memory repo path (else `config.json` `memoryRepo` from `aflt memory init`). Also injected on launch when `agentDocs` is enabled. |
| `AFLT_DOCS_PROCESS` / `AFLT_AGENT_DOCS` / `AFLT_AGENTS_MD` / `AFLT_MEMORY_PROJECT` | Set on launch/resume when `agentDocs` is enabled (paths to process doc, project AGENT-DOCS.md, AGENTS.md, memory project folder). |
| `AFLT_MEMORY_MISSING` | `1` when `agentDocs` is enabled but no memory repo is configured |
| `AFLT_LOOP` / `AFLT_LOOP_PHASE` / `AFLT_LOOP_ROOT` | Set by the loop runner for phase commands; `aflt spawn` under them tags the worker `loop-worker` and warns on stderr |
| `AFLT_LOOP_WORKER_OK` | Reason a loop phase starts AI workers; replaces the warning with a one-line note and is stored on the worker and in `loop.worker.spawned` history |
| `AFLT_NOTIFY_URL` | Opt-in webhook URL for run/turn notify (else `config.json` `notify.url`). Off unless set. |
| `AFLT_NOTIFY_KEY` | Optional notify webhook secret (else `notify.key`); sent as auth header |
| `AFLT_NOTIFY_HEADER` | Notify auth header name (default `Authorization` with `Bearer <key>`) |
| `AFLT_LOOP_HEARTBEAT_SECONDS` | Opt-in `loop.heartbeat` interval while a loop runner is live (else `config.json` `loop.heartbeatSeconds`; default off / 0) |
| `AFLT_DISPATCH_DEBOUNCE_SEC` / `AFLT_DISPATCH_BACKOFF_SEC` / `AFLT_DISPATCH_BACKOFF_CAP_SEC` / `AFLT_DISPATCH_MAX` / `AFLT_DISPATCH_MAX_ATTEMPTS` / `AFLT_DISPATCH_HOURLY_CAP` / `AFLT_DISPATCH_TIMEOUT_SEC` / `AFLT_DISPATCH_INTERVAL_SEC` / `AFLT_DISPATCH_MAX_TOTAL` | Wake dispatcher limits (defaults 90 / 60 / 900 / 5 / 3 / 6 / 180 / 15 / 30). `MAX` is resumes per pass, `MAX_TOTAL` stops `--watch`. |
| `AGENTFLEET_CURSOR_BIN` | Override `cursor-agent` |
| `AGENTFLEET_COPILOT_BIN` | Override `copilot` |
| `COPILOT_MODEL` | Default Copilot model for loop phases when phase/definition omit `model` (wins over config `defaultModel` for Copilot) |
| `AGENTFLEET_COPILOT_FALLBACK_MODEL` | When Copilot’s account default model is unavailable, retry with this model (default `auto`; `none`/empty disables) |
| `AGENTFLEET_OPENCODE_BIN` | Override `opencode` |
| `AGENTFLEET_OPENCODE_HOME` | OpenCode data dir (default `~/.local/share/opencode`) |
| `AGENTFLEET_OPENCODE_DB` | Override path to `opencode.db` (tests) |
| `AGENTFLEET_COPILOT_HOME` | Copilot home for import (else `COPILOT_HOME` / `~/.copilot`) |
| `AGENTFLEET_VIA` | Default `--via` / single-resume herdr vs plain |
| `AGENTFLEET_TMUX_SESSION` | tmux session name (default `agentfleet`) |
| `AGENTFLEET_HERDR_APP` | `0/false/off/no` → skip space/tab labels |
| `AGENTFLEET_HERDR_APP_BIN` | Override `herdr-app` |
| `AGENTFLEET_HC_BIN` | Override `hc` (default: `hc` on PATH / `~/.local/bin/hc`) |
| `AGENTFLEET_HERDR_APP_WAIT_MS` | Max ms wait for space/rename (default 5000) |
| `AGENTFLEET_HERDR_NAMES` | `0/false/off/no` → skip rename (labels still applied) |
| `HERDR_APP_HOME` | Herdr app config dir (default `~/.config/herdr-app`) |
| `AGENTFLEET_SEND_GRACE` | `aflt wait` grace after send (default 15s) |
| `AGENTFLEET_MSG_MAX_THREAD` / `AGENTFLEET_MSG_RATE` | Messaging limits (defaults 6 / 10 per 60s) |

Injected on launch (do not overwrite casually inside a session):

| Variable | Purpose |
|----------|---------|
| `AGENTFLEET_ID` | This session's af id (also used by `aflt children`) |
| `AGENTFLEET_SESSION` | Same as `AGENTFLEET_ID` (messaging / MCP identity) |
| `AGENTFLEET_MASTER` | Team master id when known |
| `AGENTFLEET_PARENT` | Set on spawned workers (master af id) |
| `AGENTFLEET_RESULT` | Handoff or summary path |
| `AGENTFLEET_PLAN` | Master plan under `$AGENTFLEET_HOME/plans/` |
| `AGENTFLEET_ROLE` | `master` or `docs` when launched via those commands |

`CURSOR_API_KEY` is a headless Cursor auth alternative to `agent login`. Never print it.

---

## Versioning and releases

- Semver: patch = fixes, minor = backward-compatible features, major = breaking changes (CLI flags, registry/config formats, removed commands).
- Every merged change adds a line under `## Unreleased` in CHANGELOG.md. Do not bump `package.json` in feature branches.
- Releases are cut deliberately by the maintainer following RELEASING.md (`npm version`, tag `vX.Y.Z`, GitHub release).
- `aflt --version` / `aflt doctor` report the installed version.

## Further reading

- [README.md](README.md) — product overview and command summary
- [CHANGELOG.md](CHANGELOG.md) — release notes
- [docs/CAPABILITIES.md](docs/CAPABILITIES.md) — engine × mode matrix and `aflt wait` outcomes
- [docs/SETUP.md](docs/SETUP.md) — environment setup, Herdr, work-computer install, troubleshooting
- [docs/PROJECT-REPO-METADATA.md](docs/PROJECT-REPO-METADATA.md) — project↔repo schema (issue #1)
- [docs/copilot-live-test.md](docs/copilot-live-test.md) — Copilot-only work Mac: validate / dry-run / live `hello-aflt` with `--fresh`, dashboard Loops success signals, results template
- `aflt help` — authoritative flag list
- `templates/orchestrator.md` / `templates/documentarian.md` — prompts injected for master and docs workers
