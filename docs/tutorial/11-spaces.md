# 11 — Named spaces

**Goals**

- Isolate a throwaway fleet with `--space`
- Create, list, show current, safely remove a space, and rehome fleet artifacts between homes
- Switch the Herdr **aflt sessions** panel between spaces
- Know per-space home, port, LaunchAgent label, memory, and notify-off default
- Use a named space for new sessions and loops (`aflt init` always creates one)
- Treat `~/.agentfleet` as the fleet root (`spaces/`) — not a selectable space
- Know that read commands like `aflt ls` refuse the fleet root and list spaces instead

## Selection

```bash
aflt --space tutorial <command> …
```

- Global `--space NAME` may appear in any position. It is the only way to pick a space besides a project's `.agentfleet.json` `"space"`; the old `AFLT_SPACE` environment variable is ignored (a terminal shows a one-line note when it is still set)
- A selected space lives in `$HOME/.agentfleet/spaces/<NAME>`; the CLI sets up that folder itself for the processes it starts (loop runners, workers, the MCP server)
- "Current space" (`aflt space current`, `current` in `aflt space ls --json`) means only the `--space` / `.agentfleet.json` selection of this one command. There is no standing current space; the live view (`aflt --interactive`) has none
- Names: `[A-Za-z0-9][A-Za-z0-9._-]*`
- **No `--space` and no project space** → fleet root (`~/.agentfleet`) is not a usable home for session creators **or** for common reads (`aflt ls`, `timeline`, `orphans`, `children`, `inbox`, `export`, `sync`, `loop status`). Those refuse with `FLEET_SPACE_REQUIRED` and list available spaces (or a create hint). `aflt new` / `run` / `loop init` / `loop run` and `service install` also refuse unless `.agentfleet.json` sets `space` or you select a named space. **`aflt dashboard`** serves every named space from one process (UI picker / `?space=`; `--space` preselects only). **`aflt --interactive`** shows every named space; it ignores `--space` (press `P` to show one project). `aflt space *`, `doctor`, `setup`, and `dashboard --snapshot` stay ungated.
- **`aflt init --isolated`** always uses the project's own space folder for that command. If a leftover shell setting redirects the fleet folder elsewhere, init warns naming the old and new paths (no hard error); remove that setting from your shell (the CLI warns about it too).

## Commands

```bash
aflt space list [--json]      # alias: aflt space ls
aflt space create <name> [--json]
aflt space current [--json]
aflt space remove <name> [--force] [--json]
aflt space archive <name> [--out DIR] [--include-engine|--no-engine] [--json]
aflt space restore <zip> [--as NAME] [--overwrite] [--no-engine] [--dry-run] [--json]
aflt space retire <name> [--archive ZIP | --no-archive] [--apply] [--yes] [--json]
aflt space rehome --from root|--from NAME --group project|cwd|loop --to NAME [--dry-run] [--json]
    [--project NAME | --cwd PATH | --loop NAME]
aflt space rehome --undo MANIFEST [--dry-run] [--json]
```

### Create

```bash
aflt space create tutorial
```

Text:

```text
created space tutorial
  path: …/.agentfleet/spaces/tutorial
  memoryRepo: …/.agentfleet/spaces/tutorial/memory
  memory: local git repo initialised (first commit made, no remote)
  service: dev.aflt.dashboard.tutorial
  notify: off
```

JSON fields include `ok`, `name`, `path`, `port` (`null` — new spaces get no dashboard port), `memoryRepo`, `memory` (`{ initialized, committed, commit, reason? }`), `serviceLabel`, `notifyEnabled: false`. Creating a name that already exists fails with `space already exists: <name> (…)`.

Selecting a space with `--space` does not create its folder by itself; `space create` (or the first command that writes state) does.

New space config records: `notify.enabled: false`, isolated `memoryRepo`, LaunchAgent label `dev.aflt.dashboard.<space>`. It does not record a dashboard port: one `aflt dashboard` serves every space. Older spaces may still have `dashboard.port`; it is read but no longer needed.

The space's `memory/` folder is set up as a local memory repo (git init, no remote, marker and templates, committed as the first commit when git has a name and email; otherwise the line reads "no commits yet: git user.name and user.email are not set") on a best-effort basis: without `git` the space is still created and the line reads `memory: not initialised (…)`. An older space whose memory folder was never initialised gets a hint from `aflt --space <name> memory status` and `aflt doctor`; run `aflt --space <name> memory init <path>` (no `--force` needed when the folder only holds aflt-made notes). See [05 — Memory](05-memory.md).

### List / current

```bash
aflt space list
aflt --space tutorial space current
```

```text
current: (none)
  tutorial  …/.agentfleet/spaces/tutorial  port=-  label=dev.aflt.dashboard.tutorial
```

With `--space tutorial` selected:

```text
current: tutorial
  tutorial  …/.agentfleet/spaces/tutorial  port=-  label=dev.aflt.dashboard.tutorial
```

Without a `--space` / `.agentfleet.json` selection for this command, `space current` prints `(none)` (JSON: `space: null`, `label: null`). "Current" never means a standing choice: each command selects its own.

`aflt space ls` is an alias of `space list`. `aflt space ls --json` returns `{ "current": null | "<name>", "spaces": [ { "name", "path", "current", "port", … } ] }` — no row for the fleet root. The Herdr panel's space picker reads this.

### Remove (safe cleanup of this tutorial)

`remove` refuses a non-empty space without `--force`. A space made by `space create` already holds a `config.json`, so plain `remove` reports `space "tutorial" is not empty (has config or other files); pass --force to remove` and exits 1; use `--force` once you are sure.

```bash
# After you are done with the throwaway tutorial space:
aflt space remove tutorial
# if it still has files:
aflt space remove tutorial --force --json
```

```text
removed space tutorial
```

Only force-remove the **tutorial** (or other throwaway) space you created for this guide — not the fleet root itself.

### Archive, retire and restore

For a space you want to keep a copy of before deleting it, `space archive` zips it (sessions, runs, loops, memory folder and, by default, the engine chats; default folder `~/aflt-archives`), `space retire` is the checked, dry-run-first delete, and `space restore <zip>` brings a zipped space back (same name, or `--as NAME`; it never merges into or silently overwrites an existing space, and `--overwrite` moves the old folder to `~/.agentfleet/restore-backups` instead of deleting it). Try it on the throwaway space:

```bash
aflt space archive tutorial --json                    # prints the zip path
aflt space restore ~/aflt-archives/<that zip> --dry-run   # checks the zip, writes nothing
```

The live view does the same with keys: `S` zips a space and deletes it (it checks for `zip` and `unzip` first and asks you to type the name), and `R` restores one (pick a zip or type a path, read what it will do, then confirm). Neither flow stops a running process for you. Full steps, the checks, what a delete also removes and keeps: [how to retire a space](../how-to/retire-a-space.md).

### Rehome (move fleet state, not project folders)

Use **`space rehome`** when a project's sessions, runs, loop state, and message logs should live under a named space but the **git checkout stays where it is**. This is not `aflt adopt` (Herdr panes only).

```bash
# Plan only — writes nothing
aflt space rehome --from root --group project --project tutorial --to tutorial --dry-run

# Move matching fleet-root artifacts into the tutorial space (creates the space if missing)
aflt space rehome --from root --group project --project tutorial --to tutorial

# By checkout path or loop name
aflt space rehome --from root --group cwd --cwd "$PWD" --to my-space
aflt space rehome --from root --group loop --loop hello-aflt --to hello-space
```

Behavior:

- **Copy → verify → delete** from the source home; never deletes until each copy is verified.
- Moves **registry rows**, `runs/<id>/`, `loops/<name>/`, and `messages/` logs for the selected group; **session `cwd` values are unchanged** (projects are not relocated).
- **`--from root`** is the fleet root `~/.agentfleet` (rehome source only — the fleet root is not a space); **`--from <space>`** uses that named space as the source. A space literally named `root` is a normal space and wins that name.
- **Skips** sessions whose cwd is missing, temp dirs like `af-pn-repo-*`, or loops whose work cwd is gone (listed in the plan).
- **Refuses** when the destination already has the same session id; **warns** on live Herdr tabs or a live loop `runner.lock`.
- Writes a manifest under `<source>/rehome/`; **`aflt space rehome --undo MANIFEST`** restores from the backup (does not invent data).

Does not restart dashboards or Herdr.

## Project space from `aflt init`

`aflt init` writes the space name into `.agentfleet.json`. **`aflt loop run`**, **`start`**, **`status`**, **`resume`**, **`approve`**,
**`pause`**, and **`stop`** apply that space automatically when no `--space` has
already selected one, and the command runs from the project (or when run/start
receives a definition path under it). `--space` still wins when set.

One live dashboard covers every space. Use the
header **Space** dropdown or `?space=` to **read and write** another home in the
same tab; `making-of` links follow that view. Cross-space loop start/resume lands
state in the viewed home and starts that loop's background runner there; no
dashboard is needed for loops to run. There is one dashboard for every space;
`--space` only picks which space it shows first:

```bash
aflt --space tutorial dashboard   # preselects ?space=tutorial
```

## Test-space workflow

1. `aflt space create tutorial`
2. Pass `--space tutorial` on each command
3. Run doctor / dry-runs / dashboard experiments there
4. `aflt --space tutorial ls` / `orphans` / `loop status` as needed
5. `aflt space remove tutorial --force` when finished

In the Herdr **aflt sessions** panel, click the space name in the header to switch among named spaces (scrollable list from `aflt space ls --json`; remembered pick wins, else the first named space is auto-selected; never a “default” row). The panel passes `--space` on each command it runs; the pick survives Herdr restarts. See [04 — Herdr](04-herdr.md).

## Try it

```bash
aflt space create tutorial   # skip if it already exists from earlier chapters
aflt --space tutorial space current --json
aflt space list --json
aflt --space tutorial doctor --json | head -c 200
```

When the whole tutorial is done and you verified you are not targeting live project data:

```bash
aflt space remove tutorial --force
aflt space current
# expect: (none)
```