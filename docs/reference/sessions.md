# Sessions & registry

[← README](../../README.md)

See also: [session lifecycle commands](session-lifecycle.md), [configuration](configuration.md), [project↔repo metadata](../PROJECT-REPO-METADATA.md), [tutorial 02 — first session and run](../tutorial/02-first-run.md).

## Sessions & registry

Home directory: **the space folder** `~/.agentfleet/spaces/<name>` (chosen with `--space` or the project's `.agentfleet.json`; the fleet root `~/.agentfleet` holds `spaces/` and is not a space). aflt sets the folder up itself for the processes it starts (see *Internals* in [named spaces](named-spaces.md)). Override registry file with **`AGENTFLEET_REGISTRY`**.

| Path | Role |
|------|------|
| `sessions.json` | Atomic registry (temp + rename; cross-process `.lock` for RMW) |
| `config.json` | Fleet defaults (`defaultEngine`, optional `memoryRepo`, `project`, `notify`, `repositories`) |
| `runs/<id>/` | Captured headless stdout + interactive `turns.jsonl` / `turns-index.json` / `usage-summary.json`; loop phases add `calls.jsonl`, `session-context.json` and `engine/` (archived engine record) |
| `loops/<name>/` | Loop `state.json`, `runner.lock`, `plan-next.json`, default `making-of.html`; `loops/definitions/` for UI-saved definitions |
| `spaces/<name>/` | Named spaces under the fleet root: each is a full home with the same layout |
| `results/` | Worker/master handoffs (`$AGENTFLEET_RESULT`) |
| `plans/` | Master plans (`$AGENTFLEET_PLAN`) |
| `messages/<masterId>.jsonl` | Team message log |
| `messages/dm__<idA>__<idB>.jsonl` | Cross-session direct-message log (sorted ids) |
| `docs/<hash>.json` | Documentarian since-tracking |
| `doc-checkpoints/<project>.json` | Opt-in agentDocs checkpoint state |
| `doc-bot-pending.json` | Batched Doc Bot pending items + batch ack records |

Each session stores identity (`id`, `title`, `chatId`, `cwd`, `branch`, `model`, `engine`), optional `project`, lifecycle `status` (`active`\|`paused`\|`done`), `tags` / `notes` / `prompt`, optional `herdr` evidence from `aflt sync`, and orchestration fields (`parent`, `role`, `task`, `result`, `workerStatus`, run pid metadata, `messaging`, …).

**Project name:** projects need **no git**. New sessions store: `--project` → parent → `AFLT_PROJECT` → `.agentfleet.json` `"project"` / `"projectId"` → `config.json` `"project"` → **unambiguous** project↔repo mapping inference (memory `<project>/.agentfleet.json` + local `config.repositories` checkouts) → git basename → cwd basename (`adhoc` for `$HOME`/`tmpdir`/`/tmp`). Existing rows without `project`: derive at read with cwd rules only (never env/global; **never rewrite** the registry). Workers inherit the master's project. Legacy alias: stored project `af` groups/displays/syncs as `aflt` (registry value unchanged). Schema: [docs/PROJECT-REPO-METADATA.md](../PROJECT-REPO-METADATA.md). Inspect with `aflt projects [--json]`.

**STATUS vs HERDR on `aflt ls`:** STATUS is saved lifecycle (a process exit does **not** mark the task done — use `aflt done`). HERDR is live runtime from `hc ls --all --json`: `running` \| `shell` \| `exited` \| `missing` \| `unknown` \| `-`. `aflt ls --json` includes effective `project` + `parent`. Archived sessions are hidden by default; `--archived` or `--all` includes them (`archived` / `archivedAt` in JSON). `aflt ls` never writes the registry; `aflt sync` persists `herdr` evidence without changing `status` / `lastUsed`. `aflt timeline` is read-only (no registry/Herdr writes).
