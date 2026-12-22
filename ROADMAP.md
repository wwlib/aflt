# Roadmap

Concise priorities for **aflt** / AgentFleet, grounded in the current tree ([README.md](README.md), [CHANGELOG.md](CHANGELOG.md)). aflt is published on npm as **`@wwlib/aflt`**; the latest release is **0.1.1**. The version was reset to **0.1.0** for that first npm publish (the earlier tagged releases, up to 1.15.16, stay in the changelog). **Unreleased** on `main` collects fixes and features since then.

This is not a commitment calendar — it guides triage and bot work. See [GOVERNANCE.md](GOVERNANCE.md) for accept/decline rules.

## Now (stabilize & polish)

- **TUI and space lifecycle** — Live view (`aflt --interactive`), now grouped by space with loops and chats nested under each one: zip/delete (`S`), restore (`R`), wording and layout for retire/restore previews, loop usage alignment with `aflt usage`, plan-writing usage in the detail pane. Continue hardening `space restore` / `space retire` edge cases from the 1.15.x and 0.1.x releases.
- **CI and quality** — Keep `npm test` green on Node 20/22/24 (Linux + macOS smoke). Hermetic tests only; never target a developer’s live `~/.agentfleet`.
- **Autonomous OSS** — Governance docs, Changesets, Renovate, npm OIDC publish workflow, issue templates (this initiative). The first releases through it, 0.1.0 and 0.1.1, are on npm.
- **Documentation** — Keep `docs/whats-new.md`, tutorial, and reference pages aligned with shipped behavior (named spaces, no fleet-root-as-space, internal home env).

## Next (multi-engine & controllers)

- **Multi-engine CLI compatibility** — First-class workflows for **Cursor**, **GitHub Copilot**, and **OpenCode** (already supported); improve parity (models, headless capture, wait semantics per [docs/CAPABILITIES.md](docs/CAPABILITIES.md)).
- **Grok Build / Grok Bot alongside Copilot** — aflt was designed for controllers (scripts, bots, master agents): notify webhooks, headless `aflt run`, and orchestration without babysitting TUIs. Roadmap: document and test Grok Build–driven routines (triage, implementation, QA) as first-class operators of this repo; ensure engine-neutral flags and cost/usage reporting stay honest across backends ([docs/reference/model-usage.md](docs/reference/model-usage.md)).

## Done

- **npm publish** — The scoped package `@wwlib/aflt` is on the public registry (`npm install -g @wwlib/aflt`), published through trusted publishing and the Changesets release train: 0.1.0 on 2026-12-21 (the version reset), then 0.1.1. The GitHub install remains an option: `npm install -g github:wwlib/aflt`.

## Medium term

- **Loops** — Runner reliability (crashed runner recovery), `waitFor` dependencies, config reload, eval gate clarity, hello-aflt and self-improve examples as regression anchors.
- **Dashboard** — Viewer-only loop control via `ensureLoopRunner`; Usage view parity with CLI; history/graph polish.
- **Messaging & tasks** — Wake dispatch, channels, MCP tools for fleet coordination (opt-in per project).

## Explicit non-goals (unless Andrew re-scopes)

- Replacing Cursor/Copilot/OpenCode/Grok CLIs themselves.
- Hosted multi-tenant SaaS for aflt (local CLI + optional dashboard remain the model).
- Breaking registry or space layout without a **major** version and `needs-andrew` approval.

## How items enter the roadmap

- **Accepted** GitHub issues labeled `feature` or `bug` that match scope.
- Maintainer (Andrew) or **needs-andrew** approved epics.
- Release feedback and eval/loop dogfood (Tile Quest RPG recipe, hello-aflt, copilot-live-test runbook).

For release mechanics and semver, see [RELEASING.md](RELEASING.md).