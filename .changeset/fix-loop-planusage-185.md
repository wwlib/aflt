---
"@wwlib/aflt": patch
---

Fix `aflt loop status` attributing another loop's plan-writing (`loop init`) usage as this loop's `planUsage` when a space holds multiple loops. Plan drafting is now matched via the loop-init stamp and the init session for this loop's project folder (cwd), not by shared project or loop name tags in the space.