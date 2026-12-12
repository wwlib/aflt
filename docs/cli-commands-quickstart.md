# Command-line quick start (reference)

[← README](../README.md)

The raw command block that used to be the README quick start. For the guided path (live view + start flow) see [cli-quickstart-loops.md](cli-quickstart-loops.md).

## Quick start

Prefer a throwaway space while learning: see the [tutorial](tutorial/README.md) (`aflt space create tutorial`).

```bash
# Session commands need a named space (the fleet root ~/.agentfleet is refused)
aflt space create demo

# Interactive tracked session (create-chat / mint UUID → register → launch)
aflt --space demo new "auth-refactor" --cwd ~/src/app-wt-auth --prompt "Refactor auth to JWT"

# Default engine for NEW sessions
aflt engine                 # print + source (flag/env/config/builtin)
aflt cursor                 # or: aflt copilot / aflt engine copilot

# Headless one-shot (create or resume; capture to <space>/runs/)
aflt --space demo run "auth-refactor" --engine cursor --prompt "Summarize the current branch" --mode ask --cwd ~/src/app-wt-auth
aflt --space demo log auth-refactor

# List / resume
aflt --space demo ls
aflt --space demo resume auth-refactor          # Herdr when hc on PATH; Attach: hc attach <name>
aflt --space demo resume                        # or aflt pick — TTY multi-select
aflt --space demo resume --all --via herdr      # fleet reopen after reboot

# New looped project: folder + git + space + SPEC/AGENTS, then a drafted loop
# Select spaces with --space or .agentfleet.json; aflt sets AGENTFLEET_HOME itself for the processes it starts.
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
aflt --space demo master --goal "Split auth into helpers + tests" --cwd ~/src/app --headless --force
aflt --space demo spawn --parent <master> --prompt "…" --detach
aflt --space demo wait --parent <master>
aflt --space demo result <worker-id>
aflt --space demo result <worker-id> --json
aflt --space demo result <worker-id> --require-fresh   # exit 1 if handoff is stale
```
