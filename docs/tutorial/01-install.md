# 01 — Install and setup

**Goals**

- Install `aflt` the same ways README / AGENTS.md describe
- Fix PATH (`~/.local/bin` and the npm global bin)
- Use `aflt doctor` and `aflt setup` (preview vs `--apply`)
- Install engines yourself — setup never does

For environment depth (Herdr, work laptop, tmux/WezTerm), use [docs/SETUP.md](../SETUP.md) instead of repeating it here.

## Requirements

- **Node ≥ 20.10** (`package.json` `engines`; `npm test` needs it)
- Zero npm runtime dependencies beyond Node

## Install the CLI

**`@wwlib/aflt`** is published on npm — install it globally with the command below. Keep **install**, **machine setup**, **project onboarding**, and **workflows** separate.

```bash
npm install -g @wwlib/aflt

# Same package from GitHub:
# npm install -g github:wwlib/aflt

# Contributors / checkout:
#   cd /path/to/aflt && npm link
#   # or: npm install -g .
#   # or: chmod +x bin/af.js   # git stores it non-executable; symlinks need the exec bit
#   #     for n in agentfleet af aflt; do ln -sfn "$(pwd)/bin/af.js" ~/.local/bin/$n; done
```

Checkout or fork: see [Install from a checkout or a fork](#install-from-a-checkout-or-a-fork-when-npm-blocks-the-package).

Bin entries are `aflt`, `af`, and `agentfleet` (same CLI). Ensure the npm global bin dir (and `~/.local/bin` if you use clone-backed symlinks) is on **PATH**. The CLI never edits your shell rc — print PATH instructions only; you edit them yourself.

**Migration** from older `~/.local/bin/{aflt,af,agentfleet}` checkout symlinks: after a global npm install, point `which aflt` at the npm binary. `aflt setup` refuses to overwrite an unrelated `~/.local/bin` name unless `--force`.

```bash
aflt --version
# e.g. aflt 1.5.0

aflt --version --json
# {"version":"1.5.0"}

aflt engine              # print default engine + source (env / config / builtin)
aflt engine cursor       # or: aflt engine copilot | aflt engine opencode — persist defaultEngine
aflt doctor --strict     # preflight: engines, home, optional --loop FILE; exit 1 on any failed check
```

## Install from a checkout or a fork (when npm blocks the package)

If your workplace blocks the registry package `@wwlib/aflt`, run `aflt` from a git checkout. `aflt` has no required runtime dependencies, so a checkout runs without `npm install`.

**1. Get the code.** Clone wwlib/aflt, or fork it on GitHub and clone your fork:

```bash
git clone https://github.com/wwlib/aflt.git
# or your fork:
git clone https://github.com/<you>/aflt.git

cd aflt
```

A downloaded source archive (zip or tarball) also works, but it is not a git checkout, so you update it by downloading again.

**2. Put `aflt` on PATH.** Pick one:

```bash
# a) npm link: links aflt, af, agentfleet into the npm global bin dir,
#    pointing at this checkout, and makes bin/af.js executable
npm link
# (npm install -g . does the same)

# b) Symlinks into ~/.local/bin: make bin/af.js executable first
chmod +x bin/af.js
mkdir -p ~/.local/bin
for n in agentfleet af aflt; do ln -sfn "$(pwd)/bin/af.js" ~/.local/bin/$n; done

# c) No install: run it with node, or add an alias to your shell rc
node /path/to/aflt/bin/af.js --version
alias aflt='node /path/to/aflt/bin/af.js'
```

Notes:

- git stores `bin/af.js` without the exec bit. Symlinks to it fail with `Permission denied` (exit 126) until you run `chmod +x bin/af.js`.
- After `chmod` (also after `npm link` or `npm install -g .`, which set the exec bit too), `git status` shows `mode change 100644 => 100755 bin/af.js`. That is a local change; leave it uncommitted.
- Option c needs no `chmod`.

**3. Check it.** PATH must include the npm global bin dir (option a) or `~/.local/bin` (option b):

```bash
which aflt
aflt --version   # e.g. aflt 0.1.1
aflt doctor
```

**4. Update.** In a plain checkout:

```bash
git pull
```

In a fork, pull from wwlib/aflt through an `upstream` remote, then update your fork:

```bash
git remote add upstream https://github.com/wwlib/aflt.git   # once
git fetch upstream
git merge upstream/main       # or: git rebase upstream/main
git push origin main
```

`npm link`, the symlinks, and the `node` alias all point at the checkout, so an update applies right away; nothing to reinstall.

**Optional packages.** `aflt --interactive` (and `--interactive --view wizard`) needs `ink` and `react`; `aflt wizard` on a terminal needs `@clack/prompts`. These come from the npm registry, not with the checkout. If the registry is reachable from your machine, install them from the checkout:

```bash
npm i ink react
npm i @clack/prompts
```

Without them, those commands print an install hint and exit; the rest of the CLI still works, for example `aflt doctor`, `aflt loop status`, `aflt run`, and `aflt wizard <recipe> --print`.

`npm install -g github:wwlib/aflt` installs from GitHub without the registry package, but it still goes through npm; if a policy blocks that too, use the checkout steps above.

## Machine setup (preview vs apply)

```bash
aflt setup                 # non-mutating plan
aflt setup --apply         # create ~/.agentfleet if missing; link aliases if needed
aflt setup --apply --herdr
aflt setup --apply --memory ~/aflt-memory
aflt setup --json
```

Default is **preview**. `--apply` performs only needed actions (idempotent). Setup never edits shell rc, never mutates sessions, never installs engines, never publishes packages.

Text preview ends with a line like:

```text
aflt setup (preview)
…
Preview only. Re-run with --apply to perform needed actions.
```

JSON includes `"mode": "preview"` or `"apply"`, plus `actions`, `engines`, `herdr`, etc.

## Doctor (read-only)

```bash
aflt doctor
aflt doctor --json
```

Checks Node, home, `hc`, engines, MCP hints, notify status (never prints the key), and DOC-AGENT freshness. Two advisory rows warn but never fail the command: `archive_tools` (are `zip` and `unzip` installed; the live view's `S` and `R` need them) and `git_identity` (are git's `user.name` and `user.email` set; the start flow's commits need them). Human lines look like:

```text
ok  node: …
ok  home: …
!!  cursor_bin: …   # example of a failing check
```

JSON: `{ "ok": true|false, "checks": [ { "name", "ok", "detail" }, … ] }`.

## Engines (install yourself)

`aflt setup` reports missing engines but **never installs them**:

| Engine | Typical install | Override |
|--------|-----------------|----------|
| Cursor CLI | `curl https://cursor.com/install -fsS \| bash` (`cursor-agent` / `agent`) | `AGENTFLEET_CURSOR_BIN` |
| Copilot CLI | `npm install -g @github/copilot` | `AGENTFLEET_COPILOT_BIN` |
| OpenCode | [opencode.ai](https://opencode.ai) install | `AGENTFLEET_OPENCODE_BIN`; data home `AGENTFLEET_OPENCODE_HOME` |

Herdr (`hc` + optional `herdr-app`) is recommended for interactive sessions but not required for headless `aflt run` / `spawn`. Pass `--herdr` to `aflt setup` only when you want templates/panel installed. Details: [SETUP.md](../SETUP.md), [CAPABILITIES.md](../CAPABILITIES.md).

## Bash completion (optional)

```bash
# source manually — the CLI does not wire this for you
source /path/to/aflt/completions/af.bash
```

Completes `aflt`, `af`, and `agentfleet`.

## Try it

Projects created with `aflt init` record a **space** in `.agentfleet.json`. When
you did not pass `--space`, these commands apply
that space automatically (same as `aflt loop init`): **loop run**, **loop
start**, **loop status**, **loop resume**, **loop approve**, **loop pause**, and
**loop stop** apply that space from the project dir. Pass `--space <name>` when
you need to override. Select spaces only with `--space` or `.agentfleet.json`;
the CLI sets up the fleet folder itself for the processes it starts.

For tutorials, use a throwaway space so doctor/setup inspect that space, not
your real fleet state:

```bash
npm install -g @wwlib/aflt
aflt space create tutorial   # if needed
aflt --space tutorial doctor --json | head -c 400
aflt --space tutorial setup --json
```

Confirm `"mode":"preview"` on setup and that you did **not** pass `--apply` unless you intend to create files under the tutorial space home.
