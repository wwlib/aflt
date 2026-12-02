# 07 — Direct messaging

**Goals**

- Enable messaging only when both sides opt in
- Use the real `msg` / `inbox` / `thread` / `mcp` commands from USAGE
- Treat messages as durable context — never as permissions
- Record whether a message is held (FYI) or a wake request, without resuming anyone yet

## Opt-in

Off by default. Enable with any of:

- `aflt msg enable <session>`
- `--messaging` on `new` / `run` / `master` / `spawn`
- Project `.agentfleet.json` `{"messaging": true}` (ancestor walk to git root)

Session `messaging: false` always wins. Messaging-enabled masters pass `messaging: true` to workers unless `--no-messaging`. **Both sender and recipient must be opted in.**

Limits: `AGENTFLEET_MSG_MAX_THREAD` (default 6), `AGENTFLEET_MSG_RATE` (default 10 per 60s). The rate limit is per sender per log (team log, DM log, or channel log), same lock as before.

## Commands

```bash
# Per-session toggle. --role also sets the coordination label.
aflt --space tutorial msg enable <session> [--role NAME] --json --dry-run
aflt --space tutorial msg disable <session> --json

# Coordination role (not orchestration role master|worker|docs)
aflt --space tutorial msg role <session> [<name>] [--clear] [--json] [--dry-run]
aflt --space tutorial msg team [<session>] [--json]

# Named channel membership, then send
aflt --space tutorial msg channel join <name> [--session S] [--json] [--dry-run]
aflt --space tutorial msg channel leave <name> [--session S]
aflt --space tutorial msg channel ls [<name>] [--json]

# Send (types: question | answer | note | blocked; default note)
# delivery: held (default) | wake. --wake and --held are shorthands.
aflt --space tutorial msg <to> <text...> [--type T] [--reply <msgId>] [--from S] \
  [--delivery held|wake] [--wake|--held] [--json] [--dry-run]

# Inbox / thread
aflt --space tutorial inbox [<session>] [--unread] [--status queued|read|completed] \
  [--delivery held|wake] [--mark-read|--mark-complete] [--as <session>] [--json]
aflt --space tutorial thread <msgId|master> [--json]
```

`<to>` = exact id, unique exact title, team aliases `master` / `all-siblings`, or a channel: `channel:<name>` / `#<name>`. `enable`, `disable`, `role`, `channel`, and `team` are subcommands — message a session with one of those titles by id. With `--reply` and no `<to>`, defaults to the reply sender. From a non-af shell, pass `--from <session>`. Inside an af-launched session, identity comes from `AGENTFLEET_SESSION` / `AGENTFLEET_ID`.

Direct sends from a master to a **non-team** session (exact id/title, not
`master` / `all-siblings` or a channel) append to `messages/dm__<idA>__<idB>.jsonl`, not the
master team log under `messages/<masterId>.jsonl`.

`aflt msg --dry-run` validates the target and body only; it does not create
`messages/` directories or lock files. Channel join/leave `--dry-run` does not write membership.

## Delivery: held vs wake

Every new message stores `delivery`:

- `held` (default) — FYI. The recipient reads it at the next turn. This is the previous behavior.
- `wake` — a request that the recipient should be resumed. **This milestone only records the intent.** Nothing resumes a cursor-agent chat, injects a prompt, or changes lifecycle.

Records written before this field existed still read. Missing `delivery` is `held`.

Find unread wake messages (what a future dispatcher will poll):

```bash
aflt --space tutorial inbox --unread --delivery wake --json
# or, for one session from a plain shell:
aflt --space tutorial inbox <session> --unread --delivery wake --json
```

MCP `read_inbox` accepts `delivery: "wake"` plus `unread_only: true`. Each row includes `delivery`. `messages.listPendingWakes(sessions)` returns `{ sessionId, sessionTitle, message }` for queued wakes and does not resume anyone.

`--mark-read` / `--mark-complete` apply to the rows you just filtered, so `--delivery wake --mark-read` marks only those wakes.

## Agent roles

`agentRole` is a short coordination label (`planner`, `reviewer`, …) stored on the session. It is **not** orchestration `role` (`master` / `worker` / `docs`), which `aflt msg role` will not change or accept as a name.

```bash
aflt --space tutorial msg role <session> planner
aflt --space tutorial msg enable <session> --role lead
aflt --space tutorial msg team <session> --json
```

`list_team` (MCP) and `aflt msg team` include `role`, `agentRole`, and `channels`. `aflt ls --json` and `aflt children --json` include `agentRole` and `channels` too.

## Channels

Membership is explicit and stored on the session as `channels` (sorted unique names). A channel is not tied to a master/worker team.

- Names match `[a-z0-9][a-z0-9_-]{0,63}` after lowercasing. `master` and `all-siblings` are reserved. `#Design` and `channel:design` are the same channel.
- `join` requires messaging to be enabled. The sender must be a member to post. `leave` does not require messaging.
- Other members with messaging on receive the message. Members with messaging off are skipped and listed. The sender does not see their own post in inbox.
- Leaving removes that channel's log from your inbox (the log file stays for remaining members).
- The log is `messages/ch__<name>.jsonl`, with the same lock, rate limit, and thread limit as a team log.
- One record per post (`scope: "channel"`, `to: "channel:<name>"`). Old team and DM lines are unchanged.

```bash
aflt --space tutorial msg channel join design --session <session>
aflt --space tutorial msg '#design' "FYI the gate is red" --from <session>
aflt --space tutorial msg channel:design "please look" --delivery wake --from <session>
```

## Marking read

Statuses: `queued` → `read` → `completed`.

`inbox --mark-read` and MCP `read_inbox` with mark flags leave rows that are
already `completed` at `completed` (they are not demoted to `read`).

From a plain shell (no `AGENTFLEET_SESSION` / `AGENTFLEET_ID`), inbox viewing stays read-only. `--mark-read` and `--mark-complete` **exit 1** with `no acting session` and write no receipts unless you name the actor:

```bash
aflt --space tutorial inbox --as <session> --mark-read --json
```

The actor has to be that inbox's session. Marking someone else's inbox is refused. Inside an af-launched session the env identity is the actor, same as before, and you can only mark your own inbox.

Messages do not inject prompts, change lifecycle/role/parent/project, or grant permissions. `delivery: wake` does not resume an agent.

## MCP

```bash
aflt mcp
# Stdio server; tools advertised only when messaging is enabled for the identity.
# Server name: af. Tools: post_message, read_inbox, list_team
# post_message.delivery: held|wake (default held). read_inbox.delivery filters rows.
# list_team rows include agentRole and channels.

aflt mcp install --engine cursor --project --cwd "$PWD" --dry-run --json
aflt mcp install --engine copilot --dry-run --json
# --write merges user config (backs up first); Cursor --project → <cwd>/.cursor/mcp.json
```

## Try it

Without live agents, dry-run enable and confirm USAGE-backed flags:

```bash
aflt space create tutorial   # if needed
aflt --space tutorial msg enable tutorial-session --role planner --dry-run --json
aflt --space tutorial inbox --json
```

Expect a clear error if the session does not exist or messaging is off — do not invent session ids from another space. A plain-shell `inbox --mark-read` without `--as` errors instead of succeeding silently.
