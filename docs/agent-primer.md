# aflt primer for AI agents — start here

You are an AI coding agent (Copilot CLI, Cursor CLI, …) that has been asked to
use **aflt** (AgentFleet). Read this page first; it is short on purpose. Pull
deeper guides on demand with `aflt guide <name>` (list: `aflt guide`). Confirm
any flag with `aflt help` or `aflt <command> --help` before you use it — never
invent flags.

## What aflt is

aflt tracks, launches, resumes and orchestrates **Copilot CLI, Cursor CLI and
OpenCode** sessions. It keeps a small registry per *space* under
`~/.agentfleet/spaces/<name>/`, runs headless one-shots that capture output,
runs master → worker fleets, and runs multi-phase **loops** (prompt → eval →
fix, with gates and budgets). It does not replace the engines; you call `aflt`
to delegate and track work.

## First five commands

Not installed? `npm install -g @wwlib/aflt` (or `npm install -g github:wwlib/aflt`).
Install only when the user asked you to.

```bash
aflt --version                 # installed version
aflt doctor                    # read-only environment check
aflt space ls                  # named spaces; pick one or create one
aflt space current             # the space --space or .agentfleet.json selects for this command (none otherwise)
aflt guide                     # guides shipped with this install
```

## Rules that matter

- **Always use a named space.** Session creators (`new`, `run`, `spawn`,
  `master`, `loop init`, `loop run`) refuse the bare fleet root. Pass
  `--space NAME` (any position), or work in a project
  whose `.agentfleet.json` records `"space"`. Create one with
  `aflt space create NAME`. Don't write into a space the user didn't choose.
- **Parse `--json`**, not tables. Use `--dry-run` to preview anything that
  mutates.
- **Permissions are explicit.** `--force` grants tools/writes for one launch;
  omit it for read-only prompts. `--allow-all` (stored, persistent) only when
  the user wants unattended agents. A space may default to it
  (`config.json` `"allowAll": true`).
- **Never commit, push, stash, reset, switch branches, or delete** unless the
  user asked for that exact action. Tell workers the same in their prompts.
- **Don't put workers in plan mode** unless the user asked for a plan.
- **Use exact ids/titles** with `rm`, `purge`, `stop`; preview destructive
  commands (`purge` and `orphans --purge` are dry-run until `--apply`).
- **Don't resume a session that is running headless** (`ls --json` shows
  `headlessRunning: true`); watch it with `tail` / `wait` instead.
- **Never print secrets** (API keys, tokens, `.env` contents).

## Core workflows

### Delegate one task and collect the result

```bash
aflt --space S run "fix-tests" --cwd "$PWD" --force --timeout 900 --json \
  --prompt "Fix the failing tests in test/foo.test.js. Acceptance: npm test passes. Do not commit."
aflt --space S log fix-tests          # captured output
aflt --space S run "fix-tests" --prompt "Also cover the empty-input case."   # continue same chat
```

### Fan out workers under a master

```bash
aflt --space S spawn --parent <master> --task helpers --prompt "…" --force --detach --json
aflt --space S spawn --parent <master> --task tests   --prompt "…" --force --detach --json
aflt --space S wait --parent <master> --timeout 1800 --json  # 0 done, 1 failed, 2 timeout, 3 waiting
aflt --space S children <master> --json
aflt --space S result <worker-id>     # handoff: Summary / Files changed / Open questions
```

Worker prompts must be self-contained: exact paths, acceptance criteria, what
not to touch. Workers don't share your context. `--detach` returns
immediately; don't use shell `&`.

**Who is the parent?** If `$AGENTFLEET_ID` is set, you were launched by aflt:
use `--parent "$AGENTFLEET_ID"` and your workers appear under you in the
dashboard. If it isn't set, either ask the human to start you with
`aflt --space S new "<title>" --cwd <repo>`, or use plain `aflt run` per task
(no parent needed). Don't start a throwaway `aflt master` just to have a
parent. A chat started outside aflt can be registered later with
`aflt import --engine copilot <session-id>`.

### Check status

```bash
aflt --space S ls --json              # workerStatus, headlessRunning, project, parent
aflt --space S tail <id> -n 80        # recent output (-f to follow)
aflt --space S timeline               # read-only session tree for this project
aflt --space S dashboard      # live UI for the human
```

### Build something bigger with a loop

A loop is a JSON definition the runner (plain code, no AI) walks phase by
phase: an agent runs each phase prompt, an eval command judges it, failures
become fix prompts, gates wait for a human, budgets cap cost.

```bash
aflt init my-project --yes --goal "…"           # folder + git + space + SPEC.md/AGENTS.md
cd my-project
aflt loop init --dry-run                         # see the drafting prompt
aflt loop init                                   # draft .agentfleet/loop.json (headless engine)
aflt loop validate .agentfleet/loop.json
aflt loop run .agentfleet/loop.json --dry-run    # check engine/model/permission per phase
aflt loop run .agentfleet/loop.json              # run (or: aflt loop start for a background runner; no dashboard needed)
aflt loop continue .agentfleet/loop.json         # append phases on a completed loop (same name)
aflt loop status <name> --json
aflt loop approve <name>                         # release a gate: "approve" phase
aflt making-of <name>                            # review every AI call + commit
```

Before writing a loop by hand, read `aflt guide loop-guide`. Map every need
to a built-in feature (`maxFixAttempts`, `type: "plan-next"`, `protected.paths`,
`gate: "approve"`, `budget.*`, ordered `engines` failover, `type: "script"`).
Don't start AI work from a script phase when a built-in covers the need.

## Working in an existing repo (long history, other contributors)

- **Give the work its own space** (`aflt space create <name>`) and pass
  `--space <name>` on every command. That
  keeps the work's sessions, logs and loop state out of the repo.
- **Don't add aflt files to the repo unless the user asks.** `aflt init
  --existing` writes `SPEC.md` / `AGENTS.md` / `.agentfleet.json` into the
  folder (it keeps existing docs unless `--force`). It's optional. Without it,
  pass `--space` and `--cwd` explicitly.
- **The repo's own instructions still apply.** Engines launched by aflt read
  the repo's `AGENTS.md` / `.github/copilot-instructions.md` as usual. Read
  them yourself before writing worker prompts, and repeat the important
  rules in each prompt.
- **Prefer scoped tasks** (`aflt run` / `spawn` with `--cwd <repo>`) over a
  loop for single changes. Each prompt names the files, the acceptance check
  (the repo's real test/build command) and "do not commit, push, switch
  branches, or edit outside these paths".
- **Loops in an existing repo:** set `"workdir": { "mode": "project" }` in
  the definition. The repo may be non-empty but must be a clean git tree
  (don't commit or stash to get there; ask the human). Without
  it, `aflt loop run` expects an empty fresh repo and refuses unless
  `--allow-existing`. Keep the definition outside the repo unless the user
  wants it committed (for example
  `<space folder>/loops/definitions/<name>.json`). Leave `onPass` at
  `none` and `allow.*` false unless the user wants commits. Use
  `protected.paths` for anything agents must not touch. `workdir.mode:
  "worktree"` isolates a loop in a git worktree, but ask the user first; some
  repos are hard to run from a second checkout.
- **Several agents in one checkout share a working tree.** Give parallel
  workers disjoint files, or run them one at a time.

## Engines

Default engine for new sessions: `--engine` → `AGENTFLEET_ENGINE` → space
`config.json` `defaultEngine` → cursor. Model: `--model`, or loop/phase
`model`, or `config.json` `defaultModel`. Existing sessions keep their engine.
Copilot folder-trust prompt in an interactive session: `aflt send <id> "1"`.

## Where to read more

| Need | Guide |
|---|---|
| Full agent reference (long; search it, don't read it all) | `aflt guide agents` |
| Every flag | `aflt help` |
| Designing a loop | `aflt guide loop-guide`, `aflt guide tutorial/09-loops` |
| New looped project end to end | `aflt guide tutorial/14-new-project` |
| Master/worker conventions | `aflt guide orchestrator` |
| Engine × mode behavior, `wait` outcomes | `aflt guide capabilities` |
| Spaces | `aflt guide tutorial/11-spaces` |
| Install / environment problems | `aflt guide setup`, `aflt guide tutorial/13-troubleshooting` |
| Messaging between sessions | `aflt guide tutorial/07-messaging` |
| Long reference pages moved out of the README | `aflt guide reference`, `aflt guide reference/loop-runner`, `aflt guide caveats` |

Get a file path instead of text with `--path`, or a GitHub link with `--url`.
