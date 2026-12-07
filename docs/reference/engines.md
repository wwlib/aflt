# Engines and run modes

[← README](../../README.md)

See also: [engine × mode capability matrix](../CAPABILITIES.md), [setup](../SETUP.md) (installing each engine CLI).

## Engines (Cursor + Copilot + OpenCode)

**New-session precedence:** `--engine` → `AGENTFLEET_ENGINE` → `$AGENTFLEET_HOME/config.json` `defaultEngine` → builtin **`cursor`**. Existing sessions always keep their recorded `engine`.

```bash
aflt engine                  # print current default + source
aflt engine copilot          # persist defaultEngine
aflt cursor / aflt copilot / aflt opencode     # aliases
```

| | Cursor | Copilot | OpenCode |
|---|--------|---------|----------|
| Binary | `cursor-agent` / `agent` (`AGENTFLEET_CURSOR_BIN`) | `copilot` (`AGENTFLEET_COPILOT_BIN`) | `opencode` (`AGENTFLEET_OPENCODE_BIN`) |
| Session id | `create-chat` UUID; resume `--resume` | Local UUID; `--session-id=` (create-or-resume; do not use `--resume=` for a fresh id) | `ses_*`; create via short-lived server, resume `--session` |
| Workspace | `--workspace` / `--trust` (default on; `--no-trust` to keep dialog) | `-C <cwd>` | Process cwd |
| Headless | `-p`, `--output-format`, `--mode ask|plan`, `--force` | `-p`, `--output-format`; `--force` → `--allow-all-tools` | `opencode run`; JSON via `--format json`; no stable permission-grant flag |
| Interactive `--force` | Unchanged for Cursor on `new`/`resume` | `--allow-all-tools` | Currently a no-op |
| Pre-approved (`allowAll`) | `--force` on every launch | `--allow-all` on every launch | Ignored (no stable flag) |
| Import | Scan `~/.cursor/chats/` | `~/.copilot/session-state/` (`AGENTFLEET_COPILOT_HOME` / `COPILOT_HOME`) | Discovery via `import` unsupported; register a known id with `add` |
| Turn capture | Uniquely mapped transcripts | `events.jsonl` | Read-only `opencode.db` |

OpenCode is a **full engine** (`--engine opencode`): headless `opencode run`, interactive `--session`, Herdr template still via `aflt herdr-templates`.

## Headless vs interactive

- **Interactive** — `aflt new`, `aflt resume`, `aflt master` (default), `aflt spawn --interactive`: TUI in Herdr (default when `hc` on PATH) or this terminal (`--here` / `--via plain`).
- **Headless** — `aflt run`, `aflt spawn` (default), `aflt master --headless`, `aflt docs`: print-mode, capture to `runs/`, exit with engine code (124 on `--timeout`). Do **not** send `aflt run` through Herdr.

Stdout = agent output; stderr = progress + `output: <path>`. Exit **75** = critical registry write failed after a run (result still printed; `--json` includes `registryWriteError`).
