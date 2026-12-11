# Configuration

[← README](../../README.md)

See also: [setup §4 configuration cheat sheet](../SETUP.md), [project↔repo metadata](../PROJECT-REPO-METADATA.md), [tutorial 06 — notify webhooks](../tutorial/06-notify.md).

## Configuration

### Project: `.agentfleet.json` (source checkout)

```json
{
  "project": "my-app",
  "messaging": true,
  "docs": true,
  "docsPaths": ["README.md", "docs/"],
  "docsInstructions": ["docs/DOCS_STYLE.md", "~/notes/af-docs.md"],
  "docsEngine": "cursor",
  "docsForce": false,
  "agentDocs": true,
  "docCheckpointHours": 4
}
```

Resolved by walking cwd → ancestors until the git root (or filesystem root). Optional `"project"` / `"projectId"` is a create-time launch default referencing the **project id** (not a checkout path). Optional `"agentDocs": true` delivers docs-process paths on launch and tracks checkpoints (`docCheckpointHours` is overdue labeling only). Fleet `config.json` `"agentDocs"` sets boundaries / requireNote / retry / batchNotify.

### Memory project metadata: `<memoryRepo>/<project>/.agentfleet.json`

Portable many-to-many project↔repo mappings (stable `id`, repository remotes, repo-relative `locations`, optional `relationships`). Machine checkout paths stay in local config. Full schema + examples: [docs/PROJECT-REPO-METADATA.md](../PROJECT-REPO-METADATA.md) and `templates/project-agentfleet.example.json`.

```bash
aflt projects              # mappings + validation problems
aflt projects my-app --json
```

### Fleet: `~/.agentfleet/config.json`

```json
{
  "defaultEngine": "cursor",
  "allowAll": false,
  "project": "ops",
  "memoryRepo": "/path/to/aflt-memory",
  "memoryActiveDays": 14,
  "notify": {
    "url": "https://hooks.example.com/aflt",
    "key": "optional-secret",
    "header": "Authorization"
  },
  "repositories": {
    "github.com/example/my-app": { "path": "~/github/example/my-app" }
  },
  "usage": {
    "cursorOwnModels": [],
    "otherModels": ["newvendor"],
    "mode": "extend"
  }
}
```

Optional `"usage"` edits the model-name patterns `aflt usage` uses to flag non-Cursor models run through Cursor: `"extend"` (default) adds the lists to the built-ins, `"replace"` swaps each list given; bad entries are ignored. Read from this file only (not from named spaces). See [model usage](model-usage.md).

Optional `"project"` is a create-time default for non-repo agent groups (after `AFLT_PROJECT`, before mapping inference / basename/`adhoc`). Optional `"memoryRepo"` is set by `aflt memory init` (override with `AFLT_MEMORY_REPO`). Optional `"memoryActiveDays"` sets the Active/Dormant threshold for root `DASHBOARD.md` (overridden by `--active-days`; default 14). Optional `"repositories"` maps normalized remote identities → local checkout paths (per machine; never commit these into the memory repo).

Optional `"notify"` enables fire-and-forget webhook POSTs when a headless `aflt run` finishes or fails (`run.completed` / `run.failed`), when an interactive turn is captured (`turn.captured`), and for `aflt loop` lifecycle (`loop.started` / `loop.phase.started` / `loop.phase.passed` / `loop.phase.failed` / `loop.completed` / `loop.failed` / `loop.stopped` / `loop.gate.waiting` / `loop.gate.approved` / opt-in `loop.heartbeat`). Off unless `notify.url` or `AFLT_NOTIFY_URL` is set. Optional `key` is sent as a header (`header` name defaults to `Authorization` with value `Bearer <key>`; custom header names get the raw key). Env overrides config (`AFLT_NOTIFY_URL` / `AFLT_NOTIFY_KEY` / `AFLT_NOTIFY_HEADER`). Bodies are small JSON: `event`, `sessionId`, `title`, `project`, `engine`, `cwd` (redacted), `exitStatus`, `timestamp`, `summary` (redacted); loop events also include `loop`, `phaseId`, `attempt`. To wake a Grok Bot routine on loop progress, set the notify URL to that bot’s webhook ingest endpoint (still opt-in; the loop never blocks on the bot). Failures are logged and never break the run. Headless `aflt run` awaits the webhook before exit; pending `turn.captured` posts are flushed on CLI shutdown. Probe with `aflt notify test`; `aflt doctor` shows status without printing the key.

### Environment

| Variable | Purpose |
|----------|---------|
| `AGENTFLEET_HOME` | Registry dir (default `~/.agentfleet`, or `~/.agentfleet/spaces/<name>` when a space is selected and this is unset) |
| `AGENTFLEET_REGISTRY` | Override `sessions.json` path |
| `AGENTFLEET_ENGINE` | Default engine for **new** sessions |
| `AFLT_PROJECT` | Default project for **new** sessions (after `--project` / parent; before `.agentfleet.json` / config / basename). No git required. |
| `AFLT_ALLOW_ALL` | `1`/`0`: default pre-approval for sessions without a stored `allowAll` (beats `config.json` `allowAll`; session `--allow-all` / `--no-allow-all` wins) |
| `AFLT_MEMORY_REPO` | Override project-memory repo path (else `config.json` `memoryRepo`) |
| `AFLT_NOTIFY_URL` | Opt-in webhook URL (else `config.json` `notify.url`); off unless set |
| `AFLT_NOTIFY_KEY` | Optional notify webhook secret (else `notify.key`) |
| `AFLT_NOTIFY_HEADER` | Notify auth header name (default `Authorization` → `Bearer <key>`) |
| `AFLT_LOOP_HEARTBEAT_SECONDS` | Opt-in `loop.heartbeat` interval (else `config.json` `loop.heartbeatSeconds`; default off) |
| `AFLT_LOOP_IDLE_TIMEOUT_SEC` | Loop engine idle timeout when phase/definition/`budget.idleTimeoutSec` is unset (default 900 seconds / 15 min; `0` disables) |
| `AFLT_LOOP_WAIT_POLL_SEC` | Seconds between `waitFor` checks while a loop phase waits on another loop or file (default 5) |
| `AFLT_NO_MODEL_CHECK` | Set to `1` to skip checking model ids with the engine before they are saved (same as `--no-check`) |
| `AFLT_LOOP_WORKER_OK` | Reason a loop phase starts AI workers with `aflt spawn`; replaces the stderr warning with a one-line note, stored on the worker and in `loop.worker.spawned` history |
| `AGENTFLEET_CURSOR_BIN` | Override `cursor-agent` |
| `AGENTFLEET_COPILOT_BIN` | Override `copilot` |
| `AGENTFLEET_COPILOT_FALLBACK_MODEL` | Retry unavailable unpinned account-default model (default `auto`; empty or `none` disables) |
| `AGENTFLEET_OPENCODE_BIN` | Override `opencode` |
| `AGENTFLEET_OPENCODE_HOME` | OpenCode data dir (default `~/.local/share/opencode`) |
| `COPILOT_MODEL` | Model for Copilot loop phases when the phase / definition set none (before `config.json` `defaultModel`) |
| `AGENTFLEET_COPILOT_HOME` | Copilot home for import (else `COPILOT_HOME` / `~/.copilot`) |
| `AGENTFLEET_VIA` | Default `--via` / single-resume herdr vs plain |
| `AGENTFLEET_TMUX_SESSION` | tmux session name (default `agentfleet`) |
| `AGENTFLEET_HERDR_APP` | `0/false/off/no` → skip space/tab labels |
| `AGENTFLEET_HERDR_APP_BIN` | Override `herdr-app` |
| `AGENTFLEET_HC_BIN` | Override `hc` |
| `AGENTFLEET_HERDR_APP_WAIT_MS` | Max ms wait for space/rename (default 5000) |
| `AGENTFLEET_HERDR_NAMES` | `0/false/off/no` → skip rename (labels still applied) |
| `HERDR_APP_HOME` | Herdr app config dir (default `~/.config/herdr-app`) |
| `AGENTFLEET_ID` / `SESSION` / `MASTER` / `PARENT` | Set on launched sessions |
| `AGENTFLEET_RESULT` / `PLAN` / `ROLE` | Handoff / plan / role on workers & masters |
| `AGENTFLEET_SEND_GRACE` | `aflt wait` grace after send (default 15s) |
| `AGENTFLEET_MSG_MAX_THREAD` / `MSG_RATE` | Messaging limits (defaults 6 / 10 per 60s) |
