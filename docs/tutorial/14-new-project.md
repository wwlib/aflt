# 14 — Start a looped project from scratch

**Goals**

- Create a project folder, git repo, space and starter docs with `aflt init`
- Draft a loop from the docs with `aflt loop init` and read what it made
- Review the draft (terminal first; the dashboard editor is optional)
- Know the eval-first layout `aflt loop init` drafts (`eval-spec` before feature milestones)
- Know what the approval gate shows, including the cost so far
- Keep a from-scratch project isolated from other files on disk

## 0. Optional: try the wizard first

For a short end-to-end walkthrough (few phases, a couple of minutes), run the
built-in **`quick-example`** recipe on a terminal:

```bash
aflt wizard quick-example                    # asks engine, model and folder, shows a summary, then starts
aflt wizard quick-example --dry-run --print  # preview the steps; runs nothing
```

It asks three questions (which agent, which model, and which project folder;
the folder is prefilled with a free name such as `quick-cli`, or `quick-cli-2`
when that is taken), then shows every other setting with its
default: folder, AI, approvals, tools, limits, git and brief. Pick **Start** or
**Change a setting…**. Both built-in recipes make local commits, so the wizard
checks git's `user.name` and `user.email` as soon as the summary is ready; if one
is missing it shows the `git config` command to run and nothing is created until
you set it (aflt never sets it for you; `aflt doctor` has the same check as
`git_identity`). The recipe then copies a tiny Node CLI brief and runs the same
path this chapter covers by hand, one progress line per step:

```
◇  Brief is ready
◇  Created project folder
◇  Saved your AI settings
◇  Saved starting docs (local commit)
◇  Wrote the plan from the brief
◇  Applied your approvals and limits
◇  Checked the plan: 2 build steps, tests, planning step
◇  Saved the loop (local commit)
◇  Checked the loop file
◇  Loop is running in the background
```

The loop keeps running in the background (no dashboard needed) and the live
view opens with it selected. The wizard also starts the one shared dashboard
when none is serving and prints its URL (`Dashboard: http://127.0.0.1:PORT/?space=<project>`,
or `Dashboard: not running. Start it with: aflt dashboard`); the wizard never
fails because of it. `n` in `aflt --interactive` starts the same flow.
Running `aflt wizard quick-example` again after a failure picks up from the
failed step. Longer example: `retro-rpg-example`. Details:
[interactive-tui.md](../interactive-tui.md#starting-something-new-n-aflt-wizard)
and [wizard-recipes.md](../wizard-recipes.md).

## 1. Pick a clean folder

A from-scratch project should start from its docs and nothing else. Use a new,
empty folder that is **not** inside another git repo and does not sit next to
similar projects; agents can search sibling folders when they get stuck.

```bash
mkdir -p ~/aflt-projects && cd ~/aflt-projects      # or: cd "$(mktemp -d /tmp/aflt-new.XXXX)"
```

## 2. `aflt init`

```bash
aflt init tile-dungeon --engine cursor --budget-hours 4
# or non-interactively with your answers as flags:
aflt init tile-dungeon --yes --engine cursor \
  --goal "A browser roguelike in plain Node and canvas" \
  --stack "Node 20, no dependencies" \
  --checks "npm test; node scripts/eval/eval.js --json" \
  --budget-credits 300 --budget-hours 4

# Optional: seed eval requirements from a human brief (copied to docs/guidance/ and linked in SPEC.md;
# without --goal, SPEC.md's "What we are building" is the brief's title and first paragraph)
aflt init chat-agent --yes --guidance examples/guidance/chat-agent-eval.md
# Other shipped briefs: examples/guidance/game-eval.md, examples/guidance/web-app-eval.md

# Existing repo (non-empty tree): add loop onboarding without wiping your code
cd /path/to/existing-app
aflt init my-app --dir . --existing --yes
```

It creates `./tile-dungeon` (or `--dir PATH`), runs `git init`, creates a space
named after the project (or `--space NAME` to override the default name)
and writes starter `SPEC.md`, `AGENTS.md` and `.agentfleet.json`
(`project`, `space`, `engine`, `budget`, `loop`). On a terminal it asks five
plain questions (goal, stack, how we know it works, credits, hours); `--yes`
skips them.

- Existing `SPEC.md` / `AGENTS.md` are kept unless `--force`; existing
  `.agentfleet.json` keys are kept too.
- A folder that holds anything besides the seed docs (`SPEC.md`, `AGENTS.md`,
  `README.md`, `.agentfleet.json`, `.agentfleet/`, `.gitignore`, `.git`) is
  refused. Pass `--existing` to set up a loop in an existing project anyway
  (`--force` also allows it and overwrites the docs).
- `aflt init` was chosen over `aflt new`, which already creates a session.

Edit `SPEC.md` and `AGENTS.md` before the next step: what to build, the
milestones, and how we know it works.

## 3. `aflt loop init`

```bash
cd tile-dungeon
git add -A && git commit -m "Seed project docs"   # if you have not committed yet
aflt loop init                       # uses the engine and space in .agentfleet.json
aflt loop init --dry-run             # print the drafting prompt; no engine call
aflt loop init --engine copilot --build-model auto --plan-model claude-sonnet-5.5
```

The engine runs headless with the loop-writing guide
([`templates/loop-guide.md`](../../templates/loop-guide.md)), your docs, and every
`docs/guidance/*.md` file (human guidance **overrides** guide defaults when they
conflict), and writes `.agentfleet/loop.json` plus one prompt file per phase under
`.agentfleet/prompts/`. Defaults: Cursor builds and plans on `auto`; Copilot
builds on `auto` and plans on `claude-sonnet-5.5`.

The recommended draft is **eval-first**: `m0` (harness and eval script), then
`eval-spec` (writes `eval/fixtures/**` from `SPEC.md` and your guidance, before
any feature code), then the feature milestones (the first one waits for your
approval so you can review the fixtures), then `eval` (the harness that runs the
locked fixtures against the real backend), `live-eval` and plan-next.
`protected.pathFromPhase` locks the fixtures after `eval-spec` and
`scripts/eval/**` after `eval`. A loop with one combined eval milestone (the
older layout) is still accepted. See [09 — Loops](09-loops.md#eval-first-loops-recommended).

If you write a kickoff note for an agent instead, point it at `aflt guide loop-guide`
and `aflt guide tutorial/09-loops` (or `--path` / `--url`). These print the guides
from the installed aflt, so the agent does not need to find the npm folder.

The draft must pass `aflt loop validate` **and** the checks policy:

| Rule | Why |
|------|-----|
| M0 builds the test harness and an eval script, and its prompt says so | everything after it is judged by them |
| eval-first (the default draft): `eval-spec` sits right after M0 and before the first feature milestone, carries `eval.coverage`, and `protected.pathFromPhase` locks `eval/fixtures/**` after it; the `eval` harness phase comes after the features | the test cases come from the spec, not from the code they judge |
| every phase has a real check (`true`, `exit 0`, `echo`, `… \|\| true` are refused) | a phase that cannot fail teaches nothing |
| checks run files inside the project (no `../` or outside scripts) | a missing outside file sends agents searching the disk |
| eval-first: the approval gate is on the first feature milestone after `eval-spec`. Legacy single eval milestone: when a `live-eval` script is present, it must sit immediately after the eval milestone, with the approval gate on the **next** phase; if there is `eval.coverage` but no live-eval, gate after the eval milestone; otherwise gate after M0 | you see fixtures (and, in the legacy layout, the live baseline) and cost before feature work |
| `budget.maxRuns` or `budget.maxHours` is set; plan-next has `budget.maxPhases` | runaway protection |
| plan-next has `"force": true` | the planner must write its plan file |

Warnings (not errors): more than 3 improve rounds of room in `maxPhases`, no
planner model, no `improveModel`, build models switching back and forth.

Problems go back to the same engine session for up to two repairs
(`--max-repairs N`). On success you get a phase summary, the drafting cost,
an `aflt loop` section appended to `AGENTS.md` (`--no-agents-pointer` to skip),
and a copy under the space's `loops/definitions/` for the dashboard editor
(`--no-dashboard` to skip). The draft gets `"workdir": { "mode": "project" }`
so it runs in its own (non-empty) project repo, next to its definition.

Example summary from a live run (Cursor, `composer-2.5`, about 20 s, 56k tokens; drafted before eval-first, so it has no `eval-spec` phase):

```
loop "tile-dungeon-iso" — engine cursor, model composer-2.5, improve rounds on composer-2.5
budget: maxRuns=45 maxHours=4 maxPhases=10
   1. m0 — check: npm test && node scripts/eval/eval.js --json
   2. m1 [⏸ approve first] — check: npm test
   3. m2 — check: npm test
   ...
   6. m5a — check: npm test && node scripts/eval/eval.js --json
   7. plan-next [plan-next, model gpt-5.3-codex] — plans improve rounds from the eval
```

## 4. Review, commit, run

```bash
aflt loop validate .agentfleet/loop.json
git add -A && git commit -m "Add aflt loop"     # the loop needs a clean repo
aflt loop run .agentfleet/loop.json --dry-run
aflt loop start .agentfleet/loop.json           # background runner; or: aflt loop run … in this terminal
```

The dashboard (Loops → Saved definitions) shows the
same definition: phase ids, checks, gates, models, prompt files and
`improveModel`. Editing there keeps fields the form has no input for.

`aflt loop start` needs no dashboard. To also watch it in the browser, serving applies
the project `space` recorded by `aflt init` when you run `aflt dashboard` from that
folder (or honor `--space`). `--space tile-dungeon` is the explicit,
safe choice when you want to be sure which home the dashboard shows:

```bash
aflt --space tile-dungeon dashboard
```

## 5. The approval gate

When the loop reaches a phase with `gate: "approve"`, the runner stops with
`status=waiting` **before** that phase's work. In an eval-first loop the gate is
on the first feature milestone after `eval-spec`, so you review the fixtures
(and their tier coverage) before any feature code is written. Simple loops
without an eval contract gate after M0.
In the legacy single-eval layout, if the draft includes a **`live-eval`** script, that script must run immediately
after the eval milestone and **before** the approval gate, which sits on the
**following** phase so you can review fixtures, tier coverage, mock score, and
the **live** baseline before feature work. If there is an eval milestone with
`eval.coverage` but no live-eval script, the gate is on the phase after the eval
milestone (no live baseline at the gate).

```
$ aflt loop status chat-agent
gate: waiting for approval before phase m1 (aflt loop approve chat-agent)
cost so far: 12.4 credits · $0.12 · 9m active · 1.5M tok
```

Copilot records credits and dollars; Cursor records no cost, so you see
`cost unknown (cursor recorded no cost) · 9m active · 1.5M tok`. The same
line is in the history, the dashboard banner, and the `loop.gate.waiting`
notify payload (`costSoFar`, `costKnown`, `credits`, `usd`, `activeHours`,
`totalTokens`, `runsUsed`). Approve with `aflt loop approve <name>`.

From outside the project folder, select the space explicitly:

```bash
aflt --space tile-dungeon loop status <loop-name> --json
aflt --space tile-dungeon loop approve <loop-name>
```

The loop name is the definition's `"name"`. Approval continues with the gated
phase; M0 and `eval-spec` (or, in the legacy layout, the eval/live-eval milestone) have already passed.

## 6. Isolation

`aflt init` and `aflt loop init` print an isolation line. Warnings name
anything outside the folder that the engine could pick up:

- a parent git repo, or `AGENTS.md` / `CLAUDE.md` / `.cursor/rules` /
  `.github/copilot-instructions.md` in a parent folder;
- global instructions (`~/.copilot/copilot-instructions.md`, `~/.cursor/rules`);
- `AFLT_MEMORY_REPO` or a memory repo outside the space;
- no named space selected, or a space that also holds sessions for other folders
  (its `results/` folder is passed to the engine with `--add-dir`).

`--isolated` turns those warnings into errors. If a leftover shell setting
redirects the fleet folder, `aflt init --isolated` uses the **project's own
space folder** for init (with a warning naming old and new paths) instead of
failing; remove that setting from your shell and rely on `--space` or project
auto-space.
Not covered by these checks:
Cursor account **User Rules** and installed skills, which Cursor adds to every
chat, and the fact that Cursor's tools can read any path on disk. The drafting
prompt, the planner prompt, the fix prompt and the starter `AGENTS.md` all tell
the agent to stay inside the project.

When a loop starts, the runner copies each `promptFile` (and any check script
outside the project, with its folder) into `<space folder>/loops/<name>/`
and resume reads the copies, so removing the checkout a loop came from does
not break it. `aflt loop validate` warns about prompt files or check commands
outside the project.

## 7. Review the making-of

Use the same explicit space selection to inspect recorded calls, phase commits,
diffs, and evals after the loop finishes:

```bash
aflt --space tile-dungeon making-of <loop-name>
```

Or use the **Making of** button in that space's dashboard.

Next: [09 — Loops](09-loops.md) for the full definition format.
