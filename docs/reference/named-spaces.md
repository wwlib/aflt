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
# in the live view (aflt --interactive): R does the same, step by step
aflt space rehome --from root --group project --project myapp --to lab --dry-run
aflt space rehome --undo ~/.agentfleet/rehome/<timestamp>.manifest.json
```

## Named spaces

- **Named spaces:** `aflt space list|ls|create|current|remove|archive|restore|retire|rehome` — isolated homes under `~/.agentfleet/spaces/<name>` via `--space` (or a project's `.agentfleet.json` `space`). **`space archive`** zips a space (+ engine chats by default); **`space restore <zip>`** brings an archived space back ([how it works](../how-to/retire-a-space.md#restore-a-space-from-its-archive)); **`space retire`** dry-runs then checked-deletes (purge sessions → `remove --force`), also clearing the space's wizard progress and Doc Bot queue entries and printing what it keeps (your project folder with its `.agentfleet.json`, Cursor's own project folder). Prefer one shared dashboard with the space switcher; a dashboard / LaunchAgent bound to one space is a stray that retire refuses until removed. How-to: [docs/how-to/retire-a-space.md](../how-to/retire-a-space.md) (the live view's `S` does archive + retire in one guided flow, and `R` restores a zip). **`space rehome`** (`--from root` is the fleet root `~/.agentfleet`, which is not a space; `--from <space>` a named space; `default` still works as a deprecated alias when no space has that name) moves registry rows, `runs/`, `loops/`, and related `messages/` into another space by project, cwd, or loop (creates destination when missing); project directories stay put; manifest + `--undo`. New spaces: no dashboard port (one `aflt dashboard` views every space; a legacy `dashboard.port` is still read), notify off, own `memoryRepo` (seeded as a local git memory repo on create, best effort, with its first commit made when git has a name and email, and one commit per loop transition after that; older uninitialised ones are fixed with `aflt --space <s> memory init <path>`), never overwrite the unlabeled LaunchAgent plist. `space remove --force` deletes the whole space dir (including `<space>/memory`) with no live checks; registry/engine home env vars redirect purge.

## What "current" means

`aflt space current` and `current` in `aflt space ls --json` report only the `--space` / `.agentfleet.json` selection of that one CLI call (`null` when none). There is no standing current space: the live view (`aflt --interactive`) reads every space and has none. The fleet root `~/.agentfleet` is not a space and there is no default space.

## Internals: `AGENTFLEET_HOME`

`AGENTFLEET_HOME` is internal plumbing, not a setting. aflt sets it (with the marker `AFLT_HOME_INTERNAL=1`) on the processes it starts (loop runners, workers, the MCP server, interactive actions, making-of) so each knows its space folder, and tests use it for throwaway homes. Do not set it yourself: pick a space with `--space` or the project's `.agentfleet.json`. When it is set in an interactive shell without the marker, aflt prints a one-line warning, `aflt doctor` reports `env/AGENTFLEET_HOME` as a warning, and `aflt space retire` refuses. An explicit value still wins for the directory. Details for agents: [AGENTS.md](../../AGENTS.md).
