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
aflt space rehome --from default --group project --project myapp --to lab --dry-run
aflt space rehome --undo ~/.agentfleet/rehome/<timestamp>.manifest.json
```

## Named spaces

- **Named spaces:** `aflt space list|ls|create|current|remove|archive|retire|rehome` — isolated homes under `~/.agentfleet/spaces/<name>` via `--space` (`AGENTFLEET_HOME` still wins for directories; conflicts print a warning). **`space archive`** zips a space (+ engine chats by default); **`space retire`** dry-runs then checked-deletes (purge sessions → `remove --force`). Prefer one shared dashboard with the space switcher; a dashboard / LaunchAgent bound to one space is a stray that retire refuses until removed. How-to: [docs/how-to/retire-a-space.md](../how-to/retire-a-space.md) (the live view's `S` does archive + retire in one guided flow). **`space rehome`** moves registry rows, `runs/`, `loops/`, and related `messages/` into another space by project, cwd, or loop (creates destination when missing); project directories stay put; manifest + `--undo`. New spaces: no dashboard port (one `aflt dashboard` views every space; a legacy `dashboard.port` is still read), notify off, own `memoryRepo` (seeded as a local git memory repo on create, best effort; older uninitialised ones are fixed with `aflt --space <s> memory init <path>`), never overwrite the default LaunchAgent plist. `space remove --force` deletes the whole space dir (including `<space>/memory`) with no live checks; registry/engine home env vars redirect purge.
