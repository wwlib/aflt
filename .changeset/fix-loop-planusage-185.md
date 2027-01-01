---
"@wwlib/aflt": patch
---

Fix `aflt loop status` attributing another loop's plan-writing (`loop init`) usage as this loop's `planUsage` when a space holds multiple loops. Each loop definition file (`out` realpath) has its own plan-draft record (`loop-init/by-out/`, loop name + session + usage delta + paths including the dashboard definitions copy); deltas use `loop-init/session-usage-baseline.json` when init reuses one engine session. Credit only when the recorded name matches; no title/tag fallback once a project has any by-out record.