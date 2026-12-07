# Agent documentation (opt-in)

[← README](../../README.md)

See also: [templates/AGENT-DOCS.md](../../templates/AGENT-DOCS.md), [templates/DOCUMENTATION-PROCESS.md](../../templates/DOCUMENTATION-PROCESS.md), [documentarian](documentarian.md), [tutorial 05 — memory, timeline, turns, and docs](../tutorial/05-memory.md).

## Agent documentation (opt-in)

**Off by default.** Enable with `.agentfleet.json` `{"agentDocs": true}` (optional `docCheckpointHours`, default 4 — overdue labeling only; elapsed time is **not** progress). Fleet knobs in `$AGENTFLEET_HOME/config.json`:

```json
{
  "agentDocs": {
    "boundaries": ["turn-complete", "run-exit"],
    "requireNote": true,
    "retryMax": 3,
    "retryBackoffMinutes": [30, 120, 360],
    "batchNotify": true
  }
}
```

```bash
# Copy templates/AGENT-DOCS.md into the project root; memory init writes DOCUMENTATION-PROCESS.md
aflt docs checkpoint request [--reason …] [--json]
aflt docs checkpoint complete --note status-notes/YYYY-MM-DDTHHMM-slug.md [--json]
aflt docs notify flush|ack|status|retry [--json]
aflt docs --status --json   # checkpoint missing/overdue/retry + docBotQueue + archive policy
aflt dashboard --snapshot out.html --json  # includes checkpoints{} + docBotQueue
aflt doctor --json          # agent_docs check (boundaries / pending / acks)
```

- Delivers project identity + memory/instruction paths on launch/resume for **Cursor and Copilot** without replacing `AGENTS.md`.
- Works with no memory repo configured; warns when memory is required but missing (`AFLT_MEMORY_MISSING=1`).
- **Cadence:** requests only at safe boundaries (`turn-complete` / `run-exit`; optional `session-launch` if listed). Never while busy; elapsed time alone never creates a request.
- **Acknowledgement:** `complete` requires a dated note under live `status-notes/` (not `archive/`).
- **Retry:** bounded backoff reminders for unacked open checkpoints (`aflt docs notify retry`).
- **Doc Bot batches:** notes are written before notify; pending turns/checkpoints flush as one message; `aflt docs notify ack` records acknowledgement. Messaging optional (context only, not permissions).
- **Archive:** live pickup ignores `status-notes/archive/`; reporting may label archived counts; aflt never auto-moves or deletes documents.
- **vs completion capture:** Copilot Task Complete capture (`aflt dashboard --capture-completions` / `lib/task-completions.js`) is a separate opt-in path into memory notes. This lifecycle covers instructions, checkpoints, archive, and batched Doc Bot context.
