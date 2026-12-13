# Doctor, setup, JSON, dry-run

[← README](../../README.md)

See also: [install details](install.md), [setup (work computer)](../SETUP.md), [tutorial 01 — install and setup](../tutorial/01-install.md), [tutorial 06 — notify webhooks](../tutorial/06-notify.md).

## Doctor, setup, JSON, dry-run

- **`aflt setup [--apply] [--json] [--herdr] [--memory <path>] [--force]`** — machine setup preview (default) or apply. Idempotent; never edits shell rc, never mutates sessions, never installs engines.
- **`aflt doctor [--json]`** — read-only checks: node, home, registry, default engine, `hc`, engines, MCP wiring hints, notify status (never prints the notify key). Three advisory rows never fail the command: `env/AGENTFLEET_HOME` (a warning when `AGENTFLEET_HOME` was exported in your shell, since it is internal to aflt and overrides `--space`; pick a space with `--space` or `.agentfleet.json`), `archive_tools` (are `zip` and `unzip` installed, needed to zip and delete a space) and `git_identity` (are git's `user.name` and `user.email` set for the current folder, needed for the wizard's commits; the row shows the `git config` commands when they are not). `--strict` adds engine CLI / sign-in / notify / free-port preflight (`--notify` live round trip, `--port N`, `--loop <file>`); only a failed check exits non-zero, warnings do not.
- **`aflt notify test [--json]`** — send a sample opt-in webhook event (`run.completed`). Requires `config.json` `notify.url` or `AFLT_NOTIFY_URL`.
- **`--json`** — machine-readable stdout on supporting commands (single JSON object where applicable).
- **`--dry-run`** — plan only; no registry/state mutation (new, run, spawn, master, docs, msg enable, adopt, cwd, rm, turns backfill, sync, herdr-*, mcp install, …). `aflt purge` / `aflt orphans` / `aflt turns backfill` are dry-run by default unless `--apply`.
