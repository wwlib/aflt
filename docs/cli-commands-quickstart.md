# Command-line quick start (reference)

[← README](../README.md)

The raw command block that used to be the README quick start. For the guided path (live view + start flow) see [cli-quickstart-loops.md](cli-quickstart-loops.md).

## Quick start

Prefer a throwaway space while learning: see the [tutorial](tutorial/README.md) (`aflt space create tutorial`).

```bash
# Interactive tracked session (create-chat / mint UUID → register → launch)
aflt new "auth-refactor" --cwd ~/src/app-wt-auth --prompt "Refactor auth to JWT"

# Default engine for NEW sessions
aflt engine                 # print + source (flag/env/config/builtin)
aflt cursor                 # or: aflt copilot / aflt engine copilot

# Headless one-shot (create or resume; capture to ~/.agentfleet/runs/)
aflt run "auth-refactor" --engine cursor --prompt "Summarize the current branch" --mode ask --cwd ~/src/app-wt-auth
aflt log auth-refactor

# List / resume
aflt ls
aflt resume auth-refactor          # Herdr when hc on PATH; Attach: hc attach <name>
aflt resume                        # or aflt pick — TTY multi-select
aflt resume --all --via herdr      # fleet reopen after reboot

# New looped project: folder + git + space + SPEC/AGENTS, then a drafted loop
unset AGENTFLEET_HOME
aflt init tile-dungeon --engine cursor && cd tile-dungeon
# Review/edit SPEC.md and AGENTS.md before drafting:
git add -A && git commit -m "Seed project docs"
aflt loop init
aflt loop validate .agentfleet/loop.json
# Review the generated definition and prompts before committing/running:
git add -A && git commit -m "Add aflt loop"
aflt loop run .agentfleet/loop.json --dry-run
aflt loop start .agentfleet/loop.json           # starts a background runner; no dashboard needed
aflt --interactive                              # watch it (every project; the dashboard is optional)

# Master + detached workers
aflt master --goal "Split auth into helpers + tests" --cwd ~/src/app --headless --force
aflt spawn --parent <master> --prompt "…" --detach
aflt wait --parent <master>
aflt result <worker-id>
aflt result <worker-id> --json
aflt result <worker-id> --require-fresh   # exit 1 if handoff is stale
```
