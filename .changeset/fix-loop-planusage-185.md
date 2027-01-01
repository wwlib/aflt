---
"@wwlib/aflt": patch
---

Fix `aflt loop status` attributing another loop's plan-writing (`loop init`) usage as this loop's `planUsage` when a space holds multiple loops. Per-definition by-out records (project path plus definitions copy in `paths[]`) store start-of-draft deltas; legacy cwd stamps migrate into by-out on the next `loop init` when `out` still exists. Read-only status never migrates or clears stamps. Attribution is definition-tied only (no loop/project name match); shared `loop-init-<project>` sessions cannot split usage across loops without per-definition records.