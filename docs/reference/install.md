# Install details

[← README](../../README.md)

The full install and machine-setup text from the README. The README keeps a short install snippet. See also: [tutorial 01 — install and setup](../tutorial/01-install.md), [setup (work computer)](../SETUP.md), [doctor, setup, JSON, dry-run](setup-doctor.md).

## Install

Step-by-step walkthrough (spaces, doctor, first run, dashboard, …): [docs/tutorial/README.md](../tutorial/README.md).

**Install** the CLI from npm ([`@wwlib/aflt`](https://www.npmjs.com/package/@wwlib/aflt)), then optionally run **machine setup**. Project onboarding (`.agentfleet.json`, `aflt memory`, …) and day-to-day workflows stay separate.

```bash
# Node >= 20.10
npm install -g @wwlib/aflt

# Same package from GitHub (optional):
# npm install -g github:wwlib/aflt

# Contributors / local checkout:
#   cd /path/to/aflt && npm link
#   # or: npm install -g .
#   # or: chmod +x bin/af.js   # git stores it non-executable; symlinks need the exec bit
#   #     for n in agentfleet af aflt; do ln -sfn "$(pwd)/bin/af.js" ~/.local/bin/$n; done

# Ensure your PATH includes the npm global bin dir (and ~/.local/bin if you
# use clone-backed symlinks). Edit your shell rc yourself — aflt never does.
```

Bin entries are `aflt`, `af`, and `agentfleet` (same CLI).

**Migration** from clone-backed `~/.local/bin` aliases: after `npm install -g @wwlib/aflt` (or the GitHub form), remove or replace old symlinks that pointed at a checkout so `which aflt` resolves to the npm-installed binary. `aflt setup` will refuse to overwrite an unrelated `~/.local/bin/aflt` unless you pass `--force`.

```bash
# Machine setup (preview by default; apply only with --apply)
aflt setup                # non-mutating plan
aflt setup --apply        # create ~/.agentfleet if missing; link aliases if needed
aflt setup --apply --herdr                  # optional Herdr templates + panel
aflt setup --apply --memory ~/aflt-memory   # optional memory repo init/register
aflt setup --json

# Engines (install yourself — setup never installs them)
curl https://cursor.com/install -fsS | bash   # agent / cursor-agent on PATH
# npm install -g @github/copilot              # optional

# Optional bash completion (source manually)
# source /path/to/aflt/completions/af.bash

aflt doctor          # read-only: node, home, hc, engines, MCP hints, notify status
aflt doctor --json
aflt doctor --strict [--notify] [--port N] [--loop FILE]   # preflight; exit 1 on any failed check
aflt notify test     # sample webhook POST (requires notify.url / AFLT_NOTIFY_URL)
```
