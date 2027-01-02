# Roadmap

Concise priorities for **aflt** / AgentFleet, grounded in the current tree ([README.md](README.md), [CHANGELOG.md](CHANGELOG.md)). aflt is published on npm as **`@wwlib/aflt`**; the latest release is **0.1.2**. The version was reset to **0.1.0** for that first npm publish (the earlier tagged releases, up to 1.15.16, stay in the changelog). **Unreleased** on `main` collects fixes and features since then.

This is not a commitment calendar — it guides triage and bot work. See [GOVERNANCE.md](GOVERNANCE.md) for accept/decline rules.

## Direction

**aflt is primarily a tool for agents.** The usual interface is a prompt handed to an agent, for example: *To agent: Please get familiar with aflt and use it to …* Humans delegate through agents; an agent should be able to learn and operate aflt from this repository and the CLI alone, without depending on a maintainer in the loop.

Principles we ship toward:

1. **One agent onboarding path** — New agents run **`aflt guide start`** first (ships the short primer in `docs/agent-primer.md`: what aflt is, rules, core workflows, and which guide to read next). The long reference is [AGENTS.md](AGENTS.md) (`aflt guide agents`); it must stay the single authoritative deep doc for install, named spaces and projects, core workflows (`run`, loops, orchestration), `--json` / `--dry-run`, global exit codes, and safety rules. Point to tutorial and reference pages instead of duplicating them; extend the primer or AGENTS.md only when something is missing, not by rewriting either wholesale.
2. **Structured output** — Agents parse machine output, not tables. **Today:** most commands that mutate or report fleet state accept `--json` (listed in `aflt help`); payloads are command-specific and are described in AGENTS.md, [docs/reference/](docs/reference/), and tests — there is no one JSON Schema file yet. **Documented global exit codes** are `0` ok, `1` error, `2` wait timeout (`aflt wait`), `3` waiting (approval gates, `needs_human`, and similar), and `75` critical registry write after a run; headless `aflt run` also uses **124** on timeout. **Goal:** every agent-facing command has a stable, documented JSON shape and any command-specific exit codes are spelled out next to the global set in the reference.
3. **Errors say what to do next** — stderr and JSON error fields should name the fix or the next command (for example which `--space` to pass, or `aflt loop approve` at a gate), not only what failed.
4. **Interactive UI is for humans** — `aflt --interactive` (aflti) is the window onto agent work: watch loops and sessions, review, approve, and intervene. It is not the primary control plane; agents drive aflt headlessly via the CLI.

## Now (stabilize & polish)

- **Agent operability** — Keep `aflt guide start` and [AGENTS.md](AGENTS.md) accurate with shipped behavior; tighten error messages and `--json` fields where agents routinely parse output; prefer those entry points and reference pages over scattering the same facts in new docs.
- **TUI and space lifecycle** — Live view (`aflt --interactive`), grouped by space with loops and chats nested under each header: zip/delete (`S`), restore (`R`), retire/restore previews, loop usage aligned with `aflt usage`, plan-writing usage in the detail pane — all for human visibility while agents run headlessly. Continue hardening `space restore` / `space retire` edge cases from the 1.15.x and 0.1.x releases.
- **CI and quality** — Keep `npm test` green on Node 20/22/24 (Linux + macOS smoke). Hermetic tests only; never target a developer’s live fleet data under `~/.agentfleet`.
- **Autonomous OSS** — Governance docs, Changesets, Renovate, npm OIDC publish workflow, issue templates (this initiative). Releases through **0.1.2** are on npm.
- **Documentation** — Keep `docs/whats-new.md`, tutorial, and reference pages aligned with shipped behavior (named spaces only, no fleet-root-as-workspace).

## Next (multi-engine & controllers)

- **Multi-engine CLI compatibility** — First-class workflows for **Cursor**, **GitHub Copilot**, and **OpenCode** (already supported); improve parity (models, headless capture, wait semantics per [docs/CAPABILITIES.md](docs/CAPABILITIES.md)) so agents get the same flags and outcomes regardless of engine.
- **Grok Build / Grok Bot alongside Copilot** — aflt was designed for controllers (scripts, bots, master agents): notify webhooks, headless `aflt run`, and orchestration without babysitting TUIs. Roadmap: document and test Grok Build–driven routines (triage, implementation, QA) as first-class operators of this repo; ensure engine-neutral flags and cost/usage reporting stay honest across backends ([docs/reference/model-usage.md](docs/reference/model-usage.md)).

## Done

- **npm publish** — The scoped package `@wwlib/aflt` is on the public registry (`npm install -g @wwlib/aflt`), published through trusted publishing and the Changesets release train: 0.1.0 on 2026-12-21 (the version reset), then 0.1.1 and **0.1.2**. The GitHub install remains an option: `npm install -g github:wwlib/aflt`.

## Medium term

- **Loops** — Runner reliability (crashed runner recovery), `waitFor` dependencies, config reload, eval gate clarity, hello-aflt and self-improve examples as regression anchors agents can rely on.
- **Dashboard** — Viewer-only loop control via `ensureLoopRunner`; Usage view parity with CLI; history/graph polish for humans reviewing agent runs.
- **Messaging & tasks** — Wake dispatch, channels, MCP tools for fleet coordination (opt-in per project).

## Explicit non-goals (unless Andrew re-scopes)

- Replacing Cursor/Copilot/OpenCode/Grok CLIs themselves.
- Hosted multi-tenant SaaS for aflt (local CLI + optional dashboard remain the model).
- Making `aflt --interactive` the mandatory or primary way to run loops (agents use the CLI; humans may use aflti to supervise).
- Breaking registry or space layout without a **major** version and `needs-andrew` approval.

## How items enter the roadmap

- **Accepted** GitHub issues labeled `feature` or `bug` that match scope.
- Maintainer (Andrew) or **needs-andrew** approved epics.
- Release feedback and eval/loop dogfood (Tile Quest RPG recipe, hello-aflt, copilot-live-test runbook).

For release mechanics and semver, see [RELEASING.md](RELEASING.md).