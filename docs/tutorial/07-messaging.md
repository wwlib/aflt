# 07 — Direct messaging

**Goals**

- Enable messaging only when both sides opt in
- Use the real `msg` / `inbox` / `thread` / `mcp` commands from USAGE
- Treat messages as durable context — never as permissions
- Record whether a message is held (FYI) or a wake, and resume wakes only with `aflt msg dispatch`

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

# Send (types: question | answer | note | blocked | handoff | status |
# review_request | done; default note). No --type is a note.
# delivery: held (default) | wake. --wake and --held are shorthands.
aflt --space tutorial msg <to> <text...> [--type T] [--task <id>] [--reply <msgId>] [--from S] \
  [--delivery held|wake] [--wake|--held] [--json] [--dry-run]

# Shared task list (append-only tasks/<scope>.jsonl; state is folded)
aflt --space tutorial task add "Write the parser" --body "Cover empty input" --as <session> --json
aflt --space tutorial task list [--scope S] [--status open|claimed|in_progress|blocked|review|done|canceled] --json
aflt --space tutorial task show <id> --json
aflt --space tutorial task update <id> --status in_progress --as <session>
aflt --space tutorial task claim <id> --as <session> [--force]
aflt --space tutorial task done <id> --as <session>
aflt --space tutorial msg <agent> "yours" --type handoff --task <id> --from <session>

# Resume sessions that have unread wakes. One-shot unless --watch.
aflt --space tutorial msg dispatch [--watch] [--passes N] [--interval SEC] [--max N] \
  [--timeout SEC] [--no-allow-all] [--dry-run] [--json]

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
`messages/` directories or lock files. Channel join/leave `--dry-run` does not write membership. A dry-run that names `--task` also leaves `tasks/` untouched.

## Tasks and handoffs

Tasks are a shared list for the sessions in a space. The log is append-only JSONL at `$AGENTFLEET_HOME/tasks/<scope>.jsonl`. `aflt task list` and `task show` fold that log into the current task: id, title, body, status (`open`, `claimed`, `in_progress`, `blocked`, `review`, `done`, `canceled`), owner, createdBy, links, and history. Scope defaults to the acting session's project, otherwise `fleet`. `claim` and `done` need `--as <session>` or `AGENTFLEET_SESSION`.

Message types are `question`, `answer`, `note` (the default when `--type` is omitted), `blocked`, `handoff`, `status`, `review_request`, and `done`. A message with no type stays a note and does not change a task.

```bash
aflt --space tutorial msg <agent> "yours" --type handoff --task <id> --from <session>
```

That handoff is a normal message plus a task event: owner becomes `<agent>` and status becomes `claimed`. `blocked` sets `blocked`, `review_request` sets `review`, and `done` sets `done`. `--type status --task <id>` appends history and leaves the status as it is. Handoff needs one session (`--to` an id, a unique title, or `master`), not a channel or `all-siblings`.

Sender rules (refused with `NOT_ALLOWED` before the write): **handoff** only when the sender is the task owner, the creator on an unowned task, or the team master of the current owner; **done** (message, `aflt task done` / MCP `task_done`, or `task update --status done`) for the owner, creator, or owner's team master — a human at the CLI with no `--as` / `AGENTFLEET_SESSION` may still mark done; **`task update --owner`** follows the handoff rules (setting owner to yourself on an unowned task is a claim). Claims and task events from messages re-read under the scope lock so two agents cannot claim the same open task at once.

When `--as` or `AGENTFLEET_SESSION` is set, `aflt task` write commands require messaging enabled (same as MCP). MCP `owner` must be a registered session id or unique title, stored as the session id.

MCP exposes the same operations as `task_add`, `task_list`, `task_show`, `task_update`, `task_claim`, and `task_done` when messaging is enabled. `post_message` accepts `task_id`.

## Loops

A `blocked` message sets that loop to `needs_human` only when the **sender** is one of that loop's own agents (phase/worker sessions under the loop root, or the loop root master). The message is still delivered if an outside session sends `blocked` to a loop agent, but the loop keeps running and `needsHuman.loops` records `skipped: sender-not-in-loop`. When eligible, the runner exits `3` (same waiting code as an approval gate) and `aflt loop status` prints a NEEDS HUMAN banner. Resume with `aflt loop resume <name>` after a person has weighed in. When notify is configured, the webhook event is `message.blocked`. A runner that is still in a step stops at the next boundary instead of being killed mid-call; a `needs-human-request.json` left by a dead runner is ignored when it is older than the current runner lock.

Putting the loop's unread messages and open tasks into **plan-next** and **revise** prompts is off unless you opt in. Those prompts quote message and task text inside an **untrusted-text** block (context only, not permission), mark only the first 20 unread messages read, and leave any further unread mail for the next prompt.

```json
{ "coordination": true }
```

On the loop definition, or `"loop": { "coordination": true }` in the space `config.json`. `AFLT_LOOP_COORDINATION=1` turns it on for one run; `AFLT_LOOP_COORDINATION=0` forces it off even when the definition asks for it. A definition that sets `"coordination": false` wins over the config default.

## Memory mirror

`aflt memory sync` copies message logs and task logs into the memory repo as dated files under `<project>/_aflt/messages/` and `<project>/_aflt/tasks/` (markdown summary plus JSONL). A message is filed under the sender's project, or the recipient's project when the sender has none. A task is filed under the project whose name matches its scope. Read receipts and dispatch records are not copied.

The copy is a rewrite of each day's file from the fleet logs. Running sync twice does not add duplicate lines. Text is redacted with the same rules as other generated memory files.

The mirror is **off by default**. Turn it on with `"memory": { "mirrorCoordination": true }` in `config.json` (or top-level `"mirrorCoordination": true`), or `AFLT_MEMORY_MIRROR=1`. `AFLT_MEMORY_MIRROR=0` forces it off for one sync.

## Delivery: held vs wake

Every new message stores `delivery`:

- `held` (default) — FYI. The recipient reads it at the next turn. It does not resume anyone.
- `wake` — a request that `aflt msg dispatch` resume the recipient. **Sending the message does not resume anyone.** Lifecycle, role, parent, and project stay unchanged.

Records written before this field existed still read. Missing `delivery` is `held`.

Find unread wake messages:

```bash
aflt --space tutorial inbox --unread --delivery wake --json
# or, for one session from a plain shell:
aflt --space tutorial inbox <session> --unread --delivery wake --json
```

MCP `read_inbox` accepts `delivery: "wake"` plus `unread_only: true`. Each row includes `delivery`. `messages.listPendingWakes(sessions)` returns `{ sessionId, sessionTitle, message }` for queued wakes and does not resume anyone — `aflt msg dispatch` does.

## Dispatcher

```bash
aflt --space tutorial msg dispatch --dry-run
aflt --space tutorial msg dispatch --json
aflt --space tutorial msg dispatch --watch --interval 15
```

One-shot scans once and exits. `--watch` scans until SIGINT/SIGTERM, `--passes N`, or the resume cap. For each session that has at least one unread wake it starts **one** headless resume using that session's engine, `chatId`, and `cwd`, and hands the agent a short digest: the unread wakes, plus any unread held messages that were waiting. Held messages alone do not start a resume.

The agent is told to read the digest and mark its inbox (`aflt inbox --unread --mark-read --as <id>`). Dispatch does not mark the messages read. After a successful launch it appends a `kind: "dispatch"` receipt with `status: "delivered"` on that message's log, so the same wake is not resumed again even if it stays unread.

It will not resume:

- a session whose headless `runPid` is still alive (same guard as `aflt resume`)
- a loop container (`kind: "loop"` or a `loop-root` tag) — nothing there has a chat
- a session with no `chatId` or no `cwd`
- a session already resumed moments ago (debounce, default 90s) or still inside the hourly cap (default 6)

A failed launch is recorded `failed` and retried with exponential backoff (default 60s, doubling, cap 15 minutes) up to 3 attempts, then `abandoned`. One pass resumes at most 5 sessions (`--max`, or `AFLT_DISPATCH_MAX`). `--watch` stops after 30 resumes (`AFLT_DISPATCH_MAX_TOTAL`) so a forgotten daemon cannot run forever. Launch timeout defaults to 180s (`--timeout`, exit 124 counts as a failure).

`--dry-run` prints the session, permission mode, and argv. It does not spawn an engine or write a receipt.

### Permissions

A wake is not approval to edit, commit, or turn tools on. Dispatch uses the session's stored `allowAll` the same way any other launch does: Cursor `--force`, Copilot `--allow-all`, OpenCode unchanged (no stable grant flag). A session that was not pre-approved is resumed without those flags, and may stop at a tool prompt until it times out. `--no-allow-all` on `msg dispatch` omits the grant for that launch only and does not clear `session.allowAll`. There is no flag that turns `allowAll` on from the dispatcher.

### Notify

When a webhook is configured, a delivered resume emits `message.wake` and an abandoned wake or a loop-container wake emits `message.blocked`. Nothing is sent when notify is off. Dispatch does not wait on the webhook except that a one-shot process flushes pending posts before exit, same as other commands.

### Loop containers

```bash
aflt --space tutorial msg <loop-session> "hello" --from <session>
# exit 1: "<title>" is a loop container, not a chat
```

Direct address, a title match, and `msg master` when the master is the loop root all fail the same way. `msg channel join` refuses a loop container. If one is already a channel member, the send still reaches the other members and prints `skipped (loop container): …`.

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

Messages do not inject prompts, change lifecycle/role/parent/project, or grant permissions. `delivery: wake` does not resume an agent until something runs `aflt msg dispatch`.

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
