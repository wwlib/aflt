# 08 — Purge, orphans, and the deprecated soft archive

**Goals**

- Dry-run before any delete
- Keep a restorable copy with `aflt space archive` (a zip), not the deprecated per-session `aflt archive`
- Know what `purge` removes vs what `rm` keeps
- Never run a worked example that deletes live data outside your throwaway tutorial space

All examples below use `--space tutorial`. Use named spaces — do not point destructive commands at the fleet root or production homes.

## Keep a copy: zip a space

A restorable copy is a zip of a space. `aflt space archive <name>` writes one to `~/aflt-archives` (`--project NAME` zips one project's sessions), and `aflt space restore <zip>` brings it back. In the live view, `S` zips a space and then deletes it, after you type its name, and `R` restores a zip. Details: [11 — Named spaces](11-spaces.md) and [how to retire a space](../how-to/retire-a-space.md).

## Deprecated: soft archive / unarchive

> **Deprecated.** `aflt archive` and `aflt unarchive` only set or clear a flag in the registry. They do not make a restorable copy, they print a deprecation warning, and the dashboard and live view no longer offer a per-session Archive action. Instead:
>
> - To keep a copy, zip it: `aflt space archive <space>` (or `S` in the live view, which zips and then deletes the space), or `aflt space archive <space> --project NAME` for one project.
> - To move sessions you already soft-archived: `aflt space rehome --from <space> --archived --to <space>-archived`, then `aflt space archive <space>-archived`, then `aflt space retire <space>-archived` (or remove the rows with `aflt purge`).
> - To delete without a copy: `aflt purge` (below).

The old commands still work for migration:

```bash
aflt --space tutorial archive <title|id> --dry-run --json      # deprecated
aflt --space tutorial unarchive <title|id> --dry-run --json    # deprecated
aflt space rehome --from tutorial --archived --to tutorial-archived --dry-run --json
```

`archive` sets `archived` + `archivedAt` (status and `runs/` untouched). `--with-children` includes descendants. Refuses running/waiting (live `runPid` or Herdr working/blocked) unless `--force` (force does **not** stop the process — `aflt stop` first).

Sessions still flagged archived are hidden from `aflt ls` by default; use `--archived` or `--all`, or `v` in the live view.

## Registry remove (`rm`)

```bash
aflt --space tutorial rm <title|id> --dry-run
aflt --space tutorial rm --children <master> --dry-run
```

Removes registry rows and af-owned files under the space folder (`results/`, `plans/`). **Never** deletes `runs/<id>/`. `--keep-files`: registry only. Prefer exact ids/titles (agents: non-TTY / `--json` stay exact-only).

## Full delete: purge

```bash
# Dry-run by default (no --apply)
aflt --space tutorial purge <title|id> --json
aflt --space tutorial rm --purge <title|id> --json   # synonym

# Mutate only when intentional:
# aflt --space tutorial purge <title|id> --apply --yes --json
```

Removes: registry row, `runs/<id>/`, results/plans, master messages log, and engine Copilot/Cursor chat dir when mapping is certain. Never touches Herdr panes. OpenCode’s shared sqlite is not deleted on purge. Refuses busy sessions unless `--force`. `--yes` skips typed confirm (required for non-TTY apply). Optional: `--with-children`, `--no-engine` / `--aflt-only`, `--engine-only`, `--no-transcripts`.

Dry-run JSON includes `dryRun: true`, `apply: false`, and path actions such as `would-delete` (from the purge planner).

## Orphans scan

```bash
aflt --space tutorial orphans --json
aflt --space tutorial orphans --days 30 --engine all --json

# Selective purge of scan hits — still dry-run unless --apply
aflt --space tutorial orphans --purge --ids id1,id2 --json
# aflt --space tutorial orphans --purge --ids id1 --apply --yes --json
```

Non-destructive by default. `--purge` requires `--ids` (or TTY pick). Never auto-kills `herdr-orphan-pane`.

## Try it

Scan orphans in the **tutorial** space only (empty space → empty/harmless report):

```bash
aflt space create tutorial   # if needed
aflt --space tutorial orphans --json
aflt --space tutorial ls --archived --json
```

Do **not** run `purge --apply` or `space remove` against any home you care about as part of this exercise. Space removal is covered in [11 — Named spaces](11-spaces.md).
