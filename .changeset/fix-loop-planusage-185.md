---
"@wwlib/aflt": patch
---

Fix `aflt loop status` attributing another loop's plan-writing (`loop init`) usage as this loop's `planUsage` when a space holds multiple loops. Each loop definition file (`out` realpath) has its own plan-draft record (`loop-init/by-out/`, loop name + session + optional paths including the dashboard definitions copy); a loop is credited only when the recorded name matches. Legacy cwd stamps and title/tag fallback remain when no per-out record exists.