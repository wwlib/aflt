# Contributing to aflt

Thank you for your interest in **aflt** (AgentFleet) — a CLI that tracks, resumes, and orchestrates Cursor, Copilot, and OpenCode agents, with loops, spaces, and optional messaging.

## Bot-run project

**wwlib/aflt** is operated day-to-day by automation ([GOVERNANCE.md](GOVERNANCE.md)):

- **aflt Orchestrator** triages issues and coordinates the queue.
- **aflt Developer** implements fixes and features on branches and opens pull requests.
- A **QA bot** (for example **aflt Messaging Explorer**) reviews PRs before merge.

Humans are welcome to open issues and PRs; the same **CI** and **review** bar applies. Routine **bugs** and **minor** changes can be merged and released by bots after QA approval — see [GOVERNANCE.md](GOVERNANCE.md#auto-approved-work). Breaking changes, new runtime dependencies, and security-sensitive work require Andrew’s **`needs-andrew`** approval.

If bots are paused (**`bots-paused`** label or paused routines), expect slower automated handling.

## Before you start

- Read [README.md](README.md) for product overview and [AGENTS.md](AGENTS.md) if you are an AI agent (commands, flags, safety rules).
- Check [ROADMAP.md](ROADMAP.md) for current priorities.
- Use **named spaces** (`aflt space create …`, `--space NAME`, or project `.agentfleet.json` `space`). The fleet root `~/.agentfleet` is **not** a workspace — there is **no default space**.
- **`AGENTFLEET_HOME` is internal plumbing** set by aflt for child processes and tests. Do not document or set it as a user-facing configuration; use `--space` and `.agentfleet.json` instead.

## Reporting issues

Use the GitHub issue templates:

- **Bug report** — reproduction, expected vs actual, versions, OS.
- **Feature request** — problem, proposed behavior, alternatives.

Incomplete reports may get **`needs-info`** until details are provided.

## Pull requests

1. Fork or branch from `main` (bots use `cursor/…` branches).
2. Keep changes focused; match existing style in `lib/` and tests.
3. Run **`npm test`** locally (Node ≥ 20.10).
4. Add or update tests for behavior you change (hermetic `AGENTFLEET_TEST_HERMETIC` patterns — see `test/_setup.js`).
5. Add a **Changeset** (see `.changeset/README.md`) for user-visible changes so release notes and version bumps stay accurate.
6. Update **CHANGELOG.md** under `## Unreleased` with a short note (project convention — see [RELEASING.md](RELEASING.md)).
7. Link issues (`Fixes #123` / `Part of #123`).
8. Do **not** bump `package.json` version on feature branches (release tooling does that).

PRs need **green CI** and **QA approval** before merge to `main`, per [GOVERNANCE.md](GOVERNANCE.md).

## Running tests

```bash
npm ci    # optional but recommended
npm test
```

The suite uses Node’s built-in test runner with `test/_setup.js` and must remain hermetic. Do not point tests at real `~/.agentfleet` or live Herdr unless a test file explicitly documents a live smoke (most do not).

## Development install

From a clone:

```bash
npm install
npm link
# or chmod +x bin/af.js, then symlink it to ~/.local/bin/aflt (and af, agentfleet)
```

See [README.md](README.md#install) and [docs/reference/install.md](docs/reference/install.md).

## Releases

Maintainers and bots use **Changesets** and GitHub Actions (**npm trusted publishing / OIDC**). Contributors only add changesets and changelog lines; see [RELEASING.md](RELEASING.md) and [GOVERNANCE.md](GOVERNANCE.md#releases).

## Code of conduct

Be constructive and precise in issues and reviews. Security concerns should be reported privately to the maintainer rather than in a public issue when disclosure could harm users.

## License

By contributing, you agree that your contributions are licensed under the project [MIT](LICENSE) license.