---
"@wwlib/aflt": patch
---

Fix `aflt loop status` attributing another loop's plan-writing (`loop init`) usage as this loop's `planUsage` when a space holds multiple loops. Plan drafting is matched to this loop's definition file via the loop-init stamp `out` (and canonical realpaths), with cwd realpath checks for init sessions; loops without a matching stamp get empty `planUsage`.