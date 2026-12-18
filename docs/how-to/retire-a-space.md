# Retire (archive and delete) a named space

Safe teardown for an aflt named space under `~/.agentfleet/spaces/<name>`: inventory → stop live work → zip archive → checked delete.

The **normal** dashboard model is **one shared** `aflt dashboard` (default port 8787; optional `--space <name>` only **preselects** the UI) that uses the **space switcher** (`?space=`) to view other spaces (it is a viewer and does not run loops; loops have their own background runners). An extra dashboard or LaunchAgent whose process is **bound** to *this* space (its own `--space` / its own space folder / legacy `dashboard-serve.json` for that space without `multiSpace`) is a **stray**. Retire only refuses dashboards/LaunchAgents bound to *this* space — not the shared viewer that merely lists it.

## What this does

- **`aflt space archive <name>`** — builds a verified 0600 zip of the space directory plus engine chat data (Copilot session-state / Cursor chats + transcripts). Read-only with respect to the space and engine trees; only its private staging dir is deleted. Redacts `config.json` `notify.key`. Never copies `mcp-oauth-config` / `session-token-keys`.
- **`aflt space retire <name>`** — dry-run by default. Refuses env overrides, a per-space LaunchAgent, a live **per-space** dashboard, active loops, busy sessions, and a missing/stale archive. Unpushed in-space memory is also a blocker unless a valid `--archive` zip is supplied (the zip includes the memory tree); `--no-archive` still refuses. With `--apply` it purges every session (including archived/done) then `space remove --force`. It **never** stops processes for you.
- **`aflt space restore <zip>`** — the way back: brings the space (and, where safe, its engine chats) back from the zip. See [Restore a space from its archive](#restore-a-space-from-its-archive).
- **Deprecated:** per-session **`aflt archive`** / **`aflt unarchive`** only set the registry `archived` flag. That is **not** a restorable zip. Prefer **`aflt space archive`** (or purge when you do not need a copy). The dashboard and live view no longer offer per-session Archive actions. Legacy soft-archived rows still show with **`aflt ls --archived`** or the live view's **v** until you migrate them.

**Migrate legacy soft-archived sessions:** `aflt space rehome --from <space> --archived --to <name>-archived`, then `aflt space archive <name>-archived`, then `aflt space retire <name>-archived` (or `purge` the rows). **One project in a space:** `aflt space archive <space> --project NAME` rehomes matching sessions to a temp space, writes a verified zip, retires the temp space, and prints the zip path.

Manual equivalent: stop strays and sessions below → `space archive` (right before retire) → `purge --apply --yes` for each id → `space remove --force`.

## Env (always unset redirects first)

```bash
E="env -u AGENTFLEET_HOME -u AGENTFLEET_REGISTRY -u AGENTFLEET_COPILOT_HOME -u COPILOT_HOME -u AGENTFLEET_CURSOR_HOME -u AFLT_MEMORY_REPO"
SPACE=lab   # your space name
```

Why each matters:

| Variable | Risk |
|---|---|
| `AGENTFLEET_HOME` | Internal to aflt (aflt sets it for the processes it starts). If you exported it in your shell, retire refuses whether it points at this space or elsewhere: it wins over `--space`, so purge/remove could hit a different tree than `~/.agentfleet/spaces/$SPACE`. Unset it and use `--space`. A value aflt set itself for a child process is not blocked. |
| `AGENTFLEET_REGISTRY` | Session lookup and delete hit a different `sessions.json` than the space home. |
| `AGENTFLEET_COPILOT_HOME` / `COPILOT_HOME` | Redirect where purge looks for Copilot session-state. |
| `AGENTFLEET_CURSOR_HOME` | Redirects Cursor chats / agent-transcripts for purge. |
| `AFLT_MEMORY_REPO` | Overrides the space `config.json` memoryRepo path. |

Prefer `$E aflt --space $SPACE …` (or `$E aflt space …`) so flags resolve the named home.

## Inventory (read-only)

```bash
aflt space ls --json
du -sh ~/.agentfleet/spaces/$SPACE
$E aflt --space $SPACE ls --all --json          # check .home is the space
$E aflt --space $SPACE loop status --json
hc ls --json
$E aflt ls --all --json                         # without --space: FLEET_SPACE_REQUIRED (not a fleet-root listing)
git -C <memoryRepo> status --short
git -C <memoryRepo> log @{u}..
git -C <memoryRepo> remote -v
```

### Check for strays (unexpected per-space dashboard / LaunchAgent)

```bash
$E aflt --space $SPACE service status --json
cat ~/.agentfleet/spaces/$SPACE/dashboard-serve.json   # pid may be stale; file is never removed on exit
```

If a **per-space LaunchAgent** or a **per-space dashboard** is present, that is unexpected:

1. Uninstall the LaunchAgent: `$E aflt --space $SPACE service uninstall --json` (KeepAlive would restart a killed dashboard and **recreate the space folder** after remove — that is why the check stays).
2. Stop the per-space dashboard only after verifying: pid alive, its command/env is **this** space (`--space $SPACE`, or its environment bound to this space's folder), listening on the recorded port; then `kill -TERM <pid>` (exact pid only).

**Do NOT** stop the shared dashboard (the named-space serve process others use with the switcher, e.g. port 8787) just because this space shows up in its dropdown. Viewing via `?space=` does not bind the process to this space (`dashboard-serve.json` is written only for the home the process was started in), and retire does not count that shared dashboard as this space’s dashboard.

Engine data per `chatId`:

| Path | Purge / archive |
|---|---|
| `~/.copilot/session-state/<chatId>/` + `.session-operation-locks/<chatId>.lock` | Purge deletes; archive copies |
| `~/.copilot/mcp-oauth-config/session-token-keys/<chatId>/` | Secrets — aflt **never** touches or archives |
| `~/.copilot/session-store.db` | aflt never reads/writes; schema not documented by aflt; query read-only only |
| `~/.copilot/open-sessions-state.json` | Leave alone |
| `~/.cursor/chats/<hash>/<chatId>/` + `agent-transcripts/<chatId>/` | Purge deletes; archive copies |
| OpenCode shared sqlite | Purge skips |

`aflt space remove --force` deletes the whole space directory including the default memory git repo (`<space>/memory`) and does **not** check for remaining sessions, a live dashboard, or the LaunchAgent. `AGENTFLEET_REGISTRY`, `COPILOT_HOME`, `AGENTFLEET_COPILOT_HOME`, and `AGENTFLEET_CURSOR_HOME` redirect where purge looks.

## Stop (in order — aflt never does this for you)

1. **Stray LaunchAgent** (if installed for this space): `$E aflt --space $SPACE service uninstall --json`.
2. **Loops**: `$E aflt --space $SPACE loop stop <name>` for each active loop; recheck `runnerPid` null.
3. **Stray per-space dashboard** (only if bound to this space): verify pid / command / env / listen port, then `kill -TERM <pid>` (exact pid only). Never `pkill` / `killall`. Leave the shared dashboard alone.
4. **Sessions**: `$E aflt --space $SPACE stop <exact-id> --json` for each live pane or `runPid` (stop uses `hc` interrupt/kill for a live pane; SIGTERM to the process group then SIGKILL after 5s for headless; no-op when already finished; refuses another `runHost`).
5. Recheck `$E aflt --space $SPACE ls --all --json` and `hc ls`. Leftover panes: `hc kill <exact key>`.

## Archive

Make the archive **right before** retire so `MANIFEST.json` session ids match the current registry (`archive_stale` otherwise).

```bash
$E aflt space archive $SPACE --json
# engine data included by default; --no-engine to skip
```

Produces `~/aflt-archives/<space>-<YYYY-MM-DD>-<HHMMSS>.zip` (0600), `MANIFEST.json`, sha256. Excludes `mcp-oauth-config` / `session-token-keys`; redacts `notify.key`.

`MANIFEST.json` `skipped` lists what is not in the zip and why. A session with no engine chat gets an honest reason: `loop container (no engine chat)` for the loop root, `no engine chat for this phase type (script)` for a script phase, and `no engine chat: plan-next did not run an agent (the live score already met the target)` for a plan-next phase that short-circuited. `engine chat missing` means a chat that should exist and is gone. The `memoryRepo.git` block says whether the memory repo has commits (`hasCommits`) and how many files are uncommitted (`dirtyCount`): a space's own memory repo is committed by aflt (see [memory](../tutorial/05-memory.md)), so a finished loop shows `hasCommits: true` and `dirtyCount: 0`.

**Warn:** chat transcripts and `runs/*/engine/*.jsonl` can contain anything pasted into a chat. A memory repo **outside** the space is not in the archive.

## Delete

Preferred:

```bash
$E aflt space retire $SPACE --archive <zip> --json          # dry-run
$E aflt space retire $SPACE --archive <zip> --apply --yes --json
```

Manual:

1. `$E aflt --space $SPACE purge <id> --json` must be `ok:true` for every id (dry-run stops at the first busy session; `--apply` continues and can partially delete). Use `--with-children` or list every id. Check skip rows (non-UUID `chatId` skipped).
2. `$E aflt --space $SPACE purge <id>… --apply --yes`
3. `$E aflt space remove $SPACE --force --json` — `rm -rf` of the whole space (loops/, config.json, memory/ git repo); no live checks.

Order matters: **purge first**. `space remove` alone leaves engine chats behind.

## What else a delete removes, and what it keeps

`retire --apply` (and the live view's `S`) also cleans up pieces of aflt's own state, and Cursor's leftovers for the space itself, that live outside the space folder. The dry-run prints both lists (`would also remove:` / `would keep:`; `--json` has them under `leftovers`).

Removed with the space:

- **The wizard's saved progress** for the project (`wizard-state/progress-<recipe>-<hash>.json` and its `.log` in the fleet root), when the progress file's `space` matches, when the project folder's `.agentfleet.json` names this space, or (for older progress, when the folder is already gone) when the `.log` unambiguously shows `--space` for this space. Without this the wizard would offer to "pick up the last try" for a space that is gone. Another space's progress is never touched.
- **Doc Bot queue entries** for this space's sessions in the fleet root's `doc-bot-pending.json`. A run started from outside any space queues there, not in the space. Entries for other sessions and the batch records stay.
- **Cursor's folders for folders inside the space**, such as `~/.cursor/projects/<…>-spaces-<space>-results` (Cursor makes one when an agent runs in the space's `results/` folder). aflt finds them by the `workspacePath` in their `.workspace-trusted` note, and removes one only when that note (plus empty folders, or this space's own transcripts, which the purge removes) is all it holds, checking again just before it deletes. One that holds anything else is kept and named in the list below. Folders of other spaces, even ones whose name starts the same, are never touched.

Kept, and named in the question and in the result:

- **Your project folder and its `.agentfleet.json`.** aflt never edits or deletes your project files. The file still names the deleted space, so the next aflt command run from that folder prints one note that the space does not exist (it may have been zipped and deleted) and that commands which save state will start it empty. Remove the `"space"` line, or pass `--space`, to stop using it.
- **Cursor's own folder `~/.cursor/projects/<slug>`.** Cursor manages it, it can hold Cursor sign-in files, and the project folder it belongs to stays. The chats and transcripts in it that belong to this space's sessions are in the zip and are removed by the purge. The folder itself is not zipped, so the sign-in files never end up in a backup.
- **A Cursor folder for a folder inside the space that is not empty** (see above). It is listed so you can delete it yourself if you do not need it.

## Manual steps the CLI does not do

- Delete `~/.copilot/mcp-oauth-config/session-token-keys/<chatId>` one exact path per chat (`rm -rf -- path`).
- Optional `session-store.db` row cleanup: backup with `sqlite3 .backup`, single transaction, `PRAGMA integrity_check`. Copilot processes use the db concurrently; aflt cannot confirm table names.

## Verify

```bash
aflt space ls --json                    # space gone
# find engine paths for each chatId — nothing left
hc ls --json                            # no panes for those sessions
$E aflt --space <other-space> ls --all --json   # or another named space; bare ls errors FLEET_SPACE_REQUIRED
unzip -tq <archive.zip>
shasum -a 256 <archive.zip>
```

## From the live view

`aflt --interactive`, press `S`, pick the space, `enter`. The live view calls the same `archiveSpace` and `retireSpace` as the commands above, in this order:

0. A look for the `zip` and `unzip` programs the moment you press `S`, before the picker opens. If one is missing you get a notice with install hints (`sudo apt install zip unzip`, `brew install zip unzip`) and nothing happens. `aflt space archive` needs the same two programs, and `aflt doctor` reports them as `archive_tools`.
1. A check with no zip. If it finds anything in the way, you get a plain notice and nothing is written.
2. The zip (path and size shown).
3. The check again, with that zip.
4. A question: type the space's name to delete it (`esc` or a wrong name deletes nothing). It takes the whole screen: a short first line, then *Will remove:* (the space itself, plus what else goes: the wizard's saved progress, waiting Doc Bot entries, Cursor's folders for the space that hold only its trust marker) and *Will keep:* (your project folder and its `.agentfleet.json`, Cursor's own project folder, the zip), one item per line. After the delete, the line under the list says the space is deleted and where the zip is, and a notice lists everything that was also removed and kept, one item per line, until you close it with `esc`.

It is blocked by what blocks `space retire`: a busy session, an active loop, an environment override (checked against the environment aflt was started with), a per-space LaunchAgent or dashboard. **It stops nothing for you**: select a loop or session and press `x`, or end it yourself, then press `S` again. The zip is kept either way; after a delete it is the only copy. Project folders are kept. Any space can be deleted.

## Restore a space from its archive

The zip from `space archive` (or `S`) is the only copy of a retired space, so check that it restores before you rely on it:

```bash
aflt space restore ~/aflt-archives/lab-2026-12-12-103145.zip --dry-run   # validates, writes nothing
aflt space restore ~/aflt-archives/lab-2026-12-12-103145.zip             # restore as "lab"
aflt space restore <zip> --as lab-check                                   # a second copy under another name
```

What it checks and does:

1. **The zip.** `unzip -t` passes; only `MANIFEST.json`, `space/` and `engine/` are inside; no path escape, no symlink with entries below it, no `mcp-oauth-config` / `session-token-keys`; the manifest is a valid `aflt space archive` manifest. If anything fails nothing is written.
2. **The name.** The space is restored under the name in the manifest, or the one you give with `--as NAME` (recorded folder paths, the `config.json` space name and the service label are rewritten for the new name; project folders and loop names are unchanged). If that space already exists restore stops: pick another `--as` name, or pass `--overwrite`. `--overwrite` refuses while a loop or session runs in the existing space, and moves the old folder to `~/.agentfleet/restore-backups/<name>-<date>-<time>` (delete it yourself when you are sure).
3. **Active runs.** An archive taken while a loop runner or session was running is refused while that pid is alive on this machine (stop it first).
4. **The copy.** The space is unpacked into a hidden staging folder next to `spaces/`, its file and session counts are checked against the manifest, and it is renamed into `spaces/<name>` in one step; a failure leaves no half-restored space.
5. **Engine chats.** Cursor chats (`~/.cursor/chats/<hash>/<chatId>`), Cursor transcripts and Copilot session-state return to where the engine looks for them, only if that spot is free, the chat id and the Cursor workspace hash match this machine and the path stays inside the engine folder. Anything that already exists is left alone; the summary says what was skipped and why. `--no-engine` skips them. The summary counts chats per engine, naming only the engines in the zip: a Cursor chat and its transcript are one chat (`chats:    Cursor: 5 chats would be restored (with 5 transcripts), 0 left alone`), after the `engine:` line that counts files. `--json` has the same counts in `engine.chats` (`[{ engine, label, put, left, transcripts, reasons }]`), next to the unchanged `engine.plan`, `engine.restored` and `engine.skipped`. A chat can only resume if its project folder exists on this machine.

The summary lists the archive, the space folder, file / session / loop counts, engine items restored and skipped, and warnings (redacted secrets such as `notify.key` must be set again; a memory repo outside the space is not in the zip; symlinks in the zip are not restored). Check the result with `aflt space ls`, `aflt --space NAME ls --all` and `aflt --space NAME loop status`.

**In the live view:** press `R` (`aflt --interactive`). It checks for `zip` and `unzip`, lists the zips in `~/aflt-archives` (newest first; or type a path), shows what the restore will do and writes nothing until you press `enter` (`esc` cancels). If the space name already exists it asks: restore under a new name (same as `--as`), replace the existing one (same as `--overwrite`: the old folder is moved to `~/.agentfleet/restore-backups`, not deleted), or cancel. It runs the same checks as the command and ends with the same summary. See [the live view guide](../interactive-tui.md#restore-a-zipped-space-r).

## Things not to touch

Work repos, other spaces, the fleet root, the **shared** dashboard / other Herdr panes. Never `pkill` / `killall` / fuzzy targets — exact ids and pids only.
