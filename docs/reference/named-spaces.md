# Named spaces

[← README](../../README.md)

These parts were inside the README's "Loop runner" section; the rest of that section is in [loop-runner.md](loop-runner.md). See also: [tutorial 11 — named spaces](../tutorial/11-spaces.md), [how to retire a space](../how-to/retire-a-space.md), [sessions & registry](sessions.md) (home directory rules).

## Commands

```bash
# Named spaces (opt-in isolation)
aflt space create lab
aflt --space lab ls
aflt space list                             # alias: aflt space ls
aflt space current
aflt --space lab doctor
aflt space remove lab --force
aflt space archive lab --json
aflt space retire lab --archive ~/aflt-archives/lab-….zip --json
aflt space retire lab --archive ~/aflt-archives/lab-….zip --apply --yes --json
aflt space restore ~/aflt-archives/lab-….zip --dry-run          # check an archive, write nothing
aflt space restore ~/aflt-archives/lab-….zip                    # bring lab back
aflt space restore ~/aflt-archives/lab-….zip --as lab-copy      # or under another name
aflt space rehome --from root --group project --project myapp --to lab --dry-run
aflt space rehome --undo ~/.agentfleet/rehome/<timestamp>.manifest.json
```

## Named spaces

- **Named spaces:** `aflt space list|ls|create|current|remove|archive|restore|retire|rehome` — isolated homes under `~/.agentfleet/spaces/<name>` via `--space` (or a project's `.agentfleet.json` `space`). **`space archive`** zips a space (+ engine chats by default); **`space restore <zip>`** brings an archived space back (see below); **`space retire`** dry-runs then checked-deletes (purge sessions → `remove --force`). Prefer one shared dashboard with the space switcher; a dashboard / LaunchAgent bound to one space is a stray that retire refuses until removed. How-to: [docs/how-to/retire-a-space.md](../how-to/retire-a-space.md) (the live view's `S` does archive + retire in one guided flow). **`space rehome`** (`--from root` is the fleet root `~/.agentfleet`, which is not a space; `--from <space>` a named space; `default` still works as a deprecated alias when no space has that name) moves registry rows, `runs/`, `loops/`, and related `messages/` into another space by project, cwd, or loop (creates destination when missing); project directories stay put; manifest + `--undo`. New spaces: no dashboard port (one `aflt dashboard` views every space; a legacy `dashboard.port` is still read), notify off, own `memoryRepo` (seeded as a local git memory repo on create, best effort; older uninitialised ones are fixed with `aflt --space <s> memory init <path>`), never overwrite the unlabeled LaunchAgent plist. `space remove --force` deletes the whole space dir (including `<space>/memory`) with no live checks; registry/engine home env vars redirect purge.

## Restore an archived space

`aflt space restore <zip> [--as NAME] [--overwrite] [--no-engine] [--dry-run] [--json]` reads a zip made by `space archive` (or the live view's `S`) and puts the space back under `~/.agentfleet/spaces/<name>`. The zip is only read.

- **Checks first.** The zip must pass `unzip -t`, contain only `MANIFEST.json`, `space/` and `engine/`, have no path escapes, no entry below a symlink and no `mcp-oauth-config` / `session-token-keys`; `MANIFEST.json` must be a well-formed `aflt space archive` manifest. Nothing is written until these pass.
- **No merge, no silent overwrite.** If a space with that name exists, restore stops and says so. `--as NEW-NAME` restores under another name (recorded folder paths, the space name and the service label in the restored files are updated). `--overwrite` replaces the space, but only when no loop or session is running in it, and it keeps the old folder under `~/.agentfleet/restore-backups/` rather than deleting it.
- **No live runs.** An archive that recorded a loop runner or session as running is refused while that pid is still alive on this machine.
- **Engine chats only when safe.** Cursor chats and transcripts and Copilot session-state go back to where the engine looks for them when the destination does not exist yet, the chat id and the Cursor workspace hash match this machine and the path stays inside the engine folder. Existing chats are never overwritten; lock files are not restored; `--no-engine` skips all engine data.
- **Dry run.** `--dry-run` prints what would be restored, skipped and why, and writes nothing.

Secrets redacted at archive time (`notify.key`) stay redacted: set them again. A memory repo that lived outside the space is not in the zip. Symlinks in the zip are not restored. See [retire a space](../how-to/retire-a-space.md#restore-a-space-from-its-archive).

## What "current" means

`aflt space current` and `current` in `aflt space ls --json` report only the `--space` / `.agentfleet.json` selection of that one CLI call (`null` when none). There is no standing current space: the live view (`aflt --interactive`) reads every space and has none. The fleet root `~/.agentfleet` is not a space and there is no default space.

## Internals: `AGENTFLEET_HOME`

`AGENTFLEET_HOME` is internal plumbing, not a setting. aflt sets it (with the marker `AFLT_HOME_INTERNAL=1`) on the processes it starts (loop runners, workers, the MCP server, interactive actions, making-of) so each knows its space folder, and tests use it for throwaway homes. Do not set it yourself: pick a space with `--space` or the project's `.agentfleet.json`. When it is set in an interactive shell without the marker, aflt prints a one-line warning, `aflt doctor` reports `env/AGENTFLEET_HOME` as a warning, and `aflt space retire` refuses. An explicit value still wins for the directory. Details for agents: [AGENTS.md](../../AGENTS.md).
