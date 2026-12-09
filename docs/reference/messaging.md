# Messaging

[← README](../../README.md)

See also: [tutorial 07 — direct messaging](../tutorial/07-messaging.md), [orchestration](orchestration.md).

## Messaging

**Off by default.** Enable with `aflt msg enable <session>`, `--messaging` on `new`/`run`/`master`/`spawn`, or project `.agentfleet.json` `{"messaging": true}` (ancestor walk to git root). Session `messaging: false` overrides project. Messaging-enabled masters pass `messaging: true` to workers unless `--no-messaging`. **Both sides must opt in.** Direct targets are **exact id or unique exact title** only; `master` / `all-siblings` stay team-scoped. Channels (`channel:<name>` or `#<name>`) need an explicit `aflt msg channel join`. Cross-session DMs are durable inbox context — they do not inject prompts, change lifecycle/role/parent/project, or grant permissions. `delivery` is `held` (default; read at the next turn; does not resume anyone) or `wake` (a request for `aflt msg dispatch` to resume that session). Sending a message does not resume anyone. A loop container cannot be addressed. Status: `queued` → `read` → `completed`. Library: `require('…/lib/messages').sendDirectMessage(from, to, body, meta)` (used by turn-capture → Doc Bot and `notifyDocBot`; pass `meta.delivery` to record wake).

```bash
aflt msg enable auth-master --role lead
aflt msg role auth-w1 planner
aflt msg channel join design --session auth-w1
aflt msg master "blocked on schema" --type blocked --from auth-w1
aflt msg all-siblings "FYI" --from auth-w1
aflt msg '#design' "gate is red" --delivery wake --from auth-w1
aflt msg doc-bot "turn summary…" --from auth-w1   # cross-session DM (exact title)
aflt msg --reply <msgId> "ack" --from auth-master
aflt msg dispatch [--watch] [--dry-run] [--json]   # resume unread wakes; held does not trigger
aflt inbox [--unread] [--status queued|read|completed] [--delivery held|wake] [--mark-read|--mark-complete] [--as <session>] [--json]
aflt thread <msgId|master> [--json]
```

- **Types:** `question` \| `answer` \| `note` (default) \| `blocked` \| `handoff` \| `status` \| `review_request` \| `done` — a plain note does not change a task
- **Shared tasks (`aflt task`)** — append-only `$AGENTFLEET_HOME/tasks/<scope>.jsonl` folded into list/show. `add` / `update` / `claim` / `done` need messaging when `--as` or `AGENTFLEET_SESSION` is set (humans may `task done` without an actor). MCP `task_*` tools match when messaging is enabled; `owner` is a registered session id. `handoff --task` only from the owner, creator of an unowned task, or the owner's team master; `done --task` / `task done` / `task update` with `status: done` for owner, creator, or team master (or human CLI without an actor); `task update` changing `owner` follows the handoff rules (self-claim on an unowned task is allowed). Claims are serialized under the scope lock.
- **Loop coordination (opt-in)** — `"coordination": true` on a loop (or `loop.coordination` / `AFLT_LOOP_COORDINATION=1`) adds unread messages + open tasks to plan-next/revise prompts in an **untrusted-text** block and marks only the first 20 unread messages read. A `blocked` message stops the loop (`needs_human`, exit `3`) only when the sender is that loop's own agent; outside `blocked` messages still deliver but do not change loop state.
- **Memory mirror (opt-in)** — `aflt memory sync` can rewrite dated message/task files under `<project>/_aflt/` when `memory.mirrorCoordination: true` or `AFLT_MEMORY_MIRROR=1` (default off; redacted)
- **Delivery:** `held` (default) \| `wake` (`--delivery` or `--wake` / `--held`). Unread wakes: `aflt inbox --unread --delivery wake`. `aflt msg dispatch` resumes them (reloads sessions each watch pass; one headless launch per session, digest includes queued held messages in an untrusted-text block, skips a live `runPid` and loop containers, writes a `dispatch` receipt so the same wake is not repeated). One-shot exits `1` on launch failure; `--dry-run` prints the plan (`--dry-run --watch` is one pass unless `--passes`). Stored `allowAll` applies; `--no-allow-all` suppresses it for that launch. **Trust:** any messaging-enabled session can send a wake; dispatch then headless-resumes the recipient with stored `allowAll` unless `--no-allow-all` — message text is context only. **Interactive:** recipients open in Herdr/IDE have no `runPid`, so dispatch can start a second engine on the same chat; disable messaging or do not run dispatch for sessions you drive by hand. Old log lines without `delivery` read as `held`.
- **Roles:** `aflt msg role <session> <name>` sets `agentRole` (shown by `aflt msg team` and MCP `list_team`). Orchestration `role` stays `master` / `worker` / `docs`.
- **Channels:** `aflt msg channel join|leave <name> [--session S]`; log `messages/ch__<name>.jsonl`. Sender must be a member. Same rate limit and lock as other logs.
- **Marking:** plain-shell `--mark-read` / `--mark-complete` errors unless `--as <session>` or `AGENTFLEET_SESSION` names the actor, and only that inbox is marked.
- **Limits:** `AGENTFLEET_MSG_MAX_THREAD` (default 6), `AGENTFLEET_MSG_RATE` (default 10 / 60s)
- **Doc Bot:** enable messaging on `doc-bot`; poll `aflt inbox` / MCP `read_inbox` when idle. Checkpoints may notify via `notifyDocBot` when both sides are opted in. Captured interactive turns notify via `emitTurnCaptured` the same way.
- **Dashboard:** History shows message markers (queued→waiting, read→idle, completed→completed) and lists messages in the session history panel.
- **MCP:** `aflt mcp` exposes `post_message`, `read_inbox`, `list_team` when messaging is enabled for the inherited identity.
  - **Copilot:** per-run `--additional-mcp-config` + `--allow-tool=af` (no `~/.copilot` write on launch)
  - **Cursor:** install into project/user `mcp.json`; launches get `--approve-mcps` when an `af` server is present; install writes `${env:AGENTFLEET_SESSION}` etc. for identity forwarding

```bash
aflt mcp install --engine copilot [--write]
aflt mcp install --engine cursor --project   # <cwd>/.cursor/mcp.json
aflt mcp install --engine cursor --write     # ~/.cursor/mcp.json
```
