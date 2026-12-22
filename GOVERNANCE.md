# Governance — bot-run open source

**aflt** (AgentFleet) is maintained as an open-source project where **bots handle day-to-day engineering**, under guardrails defined here and enforced by GitHub (branch protection, CI, and human approval rules). Andrew Rapo is the project owner and final authority for items marked **needs-andrew**.

This document is the contract for triage, building, review, merge, release, and oversight. Human contributors are welcome; bots follow the same technical bar (tests, review, CI).

## Roles

| Role | Responsibility |
|------|----------------|
| **aflt Orchestrator** | Issue and PR triage, queue coordination, labels, duplicate closure, requesting missing information, weekly oversight summary to Andrew, respecting the kill switch. |
| **aflt Developer** | Implementation on feature branches, opening PRs linked to issues, Changesets for user-visible changes, responding to review feedback. Does not merge or release. |
| **QA reviewer** (e.g. **aflt Messaging Explorer**) | Independent review on every merge to `main`: code correctness, regression risk, alignment with `GOVERNANCE.md` and `ROADMAP.md`. Required approval before merge (in addition to green CI). |
| **Tech Bot** | Merges PRs to `main` and handles releases after QA approval and green CI. |

Andrew does not need to approve routine bug fixes and minor changes (see [Auto-approved work](#auto-approved-work)).

## Project scope

**In scope** for this repository:

- The **aflt** CLI (`bin/af.js`, `lib/`, shipped `docs/`, `templates/`, `examples/`, Herdr mods, completions).
- Session registry, headless runs, orchestration (`master` / `spawn` / `wait`), loops, dashboard, live view, wizard, named spaces, messaging/MCP, memory, eval helpers, and related tests/docs.

**Out of scope** (typically **declined** unless Andrew agrees):

- Unrelated products, personal support for private setups, or changes that belong in engine repos (Cursor, Copilot, OpenCode, Grok Build) rather than aflt.
- Features with no path to tests or docs in-tree.
- Requests that require violating safety rules in [AGENTS.md](AGENTS.md) (for example committing secrets, or editing eval fixtures to “game” scores without governance approval).

## Triage labels

Bots apply these GitHub labels during triage (issue templates suggest initial type; triage confirms):

| Label | Meaning |
|-------|---------|
| `bug` | Incorrect behavior, regression, or broken documented workflow. |
| `feature` | New capability or meaningful enhancement. |
| `needs-info` | Reporter must supply reproduction steps, version, OS, or expected vs actual behavior. |
| `accepted` | In scope; queued or in progress for implementation. |
| `declined` | Out of scope or wontfix; comment with reason and close when appropriate. |
| `needs-andrew` | Requires Andrew’s explicit approval before merge or release (see below). |
| `bots-paused` | **Kill switch** — no bot merges, releases, or routine triage actions until removed. |

Additional conventional labels (e.g. `documentation`, `good first issue`) may be used but do not replace the governance labels above.

## Accept / decline criteria

**Accept** (`accepted`) when:

- The request fits [project scope](#project-scope).
- There is a clear definition of done (repro for bugs, acceptance notes for features).
- Implementation can stay backward compatible **or** is explicitly tagged `needs-andrew` as a breaking/major change.
- Tests can cover behavior without pointing at a developer’s real `~/.agentfleet` (hermetic tests only).

**Decline** (`declined`) when:

- Out of scope, duplicate, or superseded.
- Cannot be reproduced after a reasonable `needs-info` round.
- Conflicts with documented invariants (named spaces only — no “default space”; do not document `AGENTFLEET_HOME` as a user-facing knob).
- Adds dependencies or security surface without `needs-andrew` approval.

## Auto-approved work

**Standing policy (Andrew):** The following may be **implemented, reviewed by QA, merged, and released by bots** without Andrew’s approval, once **CI is green** and **QA approves** the PR:

- **Bug fixes** (label `bug`, or obvious defect in merged code).
- **Minor fixes and small changes**: copy/doc fixes, test hardening, non-breaking CLI UX polish, internal refactors that preserve CLI/registry contracts, patch-level dependency updates (see Renovate policy).

This applies to **issues already in the queue** that qualify as bug or minor work when this governance goes live, not only new reports.

Bots must still:

- Open a PR (no direct commits to `main`).
- Add a Changeset when the change is user-visible (version/changelog), per [RELEASING.md](RELEASING.md) and Changesets workflow.
- Link the issue (`Fixes #NNN` or `Part of #NNN` as appropriate).

## Always requires Andrew (`needs-andrew`)

Add label **`needs-andrew`** and **do not merge** until Andrew explicitly approves, for:

| Category | Examples |
|----------|----------|
| **Breaking changes** | Removed/renamed commands or flags, incompatible `sessions.json` / loop config, behavior changes that fail semver patch/minor expectations. |
| **Major versions** | Any planned **major** semver bump (2.x, etc.). |
| **New dependencies** | New **runtime** `dependencies` or **optionalDependencies** (not dev-only/tools), or new native/binary requirements. |
| **Security-sensitive changes** | Auth, purge/archive safety, MCP/tool trust, webhook/notify handling, supply-chain (publish workflows, provenance), or anything that weakens default safety posture. |

When in doubt, prefer `needs-andrew` over silent merge.

## Review and merge gate

- **`main`** is protected: required status checks (**`npm test`** workflow), no force-push.
- **One approving review** from the designated QA bot (e.g. **aflt Messaging Explorer**) is required on every PR to `main`.
- Merge only when CI is green and governance labels allow (no open `needs-andrew` without Andrew’s approval; respect `bots-paused`).

## Releases

- **Changesets** on PRs describe user-facing changes; the release workflow opens a “Version packages” PR or publishes to npm when versions are bumped on `main`.
- **npm trusted publishing (OIDC)** — no long-lived `NPM_TOKEN` in the repo; GitHub Actions publishes with provenance when Andrew configures the trusted publisher on npmjs.com.
- **Tags** `vX.Y.Z` and GitHub Releases follow [RELEASING.md](RELEASING.md). Breaking/major releases require `needs-andrew`.

## Dependency updates

- **Renovate** (see `renovate.json`) opens update PRs.
- **Patch** updates may **auto-merge** when CI passes and governance allows (no new runtime deps — patches to existing deps only).
- **Minor** and **major** dependency updates stay open for review; **major** or new packages follow [needs-andrew](#always-requires-andrew-needs-andrew) rules.

## Kill switch

Stop all routine bot activity when either:

1. Label **`bots-paused`** is applied to the repo (or a tracking issue), **or**
2. Andrew **pauses** the Grok Build / GitHub routines that drive Orchestrator, Developer, and QA.

While paused: no merges, npm publishes, or dependency auto-merges. Triage may still **read** and comment “bots paused” if useful.

Remove the label and re-enable routines to resume.

## Weekly oversight summary

**aflt Orchestrator** sends Andrew a concise weekly summary (issue/PR thread, email, or agreed channel) covering:

- Merged PRs and closed issues (by type: bug / minor / feature).
- npm releases shipped (version numbers).
- Declined or stalled items (`declined`, long-running `needs-info`).
- Notable `needs-andrew` queue.
- High-level Cursor/agent usage or cost notes if available.

## Human contributors

Humans follow [CONTRIBUTING.md](CONTRIBUTING.md). Andrew may merge or override per owner discretion; bots still use PRs and CI for auditability unless explicitly instructed otherwise.

## References

- [ROADMAP.md](ROADMAP.md) — current priorities.
- [CONTRIBUTING.md](CONTRIBUTING.md) — how to run tests and open issues/PRs.
- [RELEASING.md](RELEASING.md) — semver and changelog discipline.
- [AGENTS.md](AGENTS.md) — rules for AI agents working in this repo.