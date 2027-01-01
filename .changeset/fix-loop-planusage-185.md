---
"@wwlib/aflt": patch
---

Fix `aflt loop status` attributing another loop's plan-writing (`loop init`) usage as this loop's `planUsage` when a space holds multiple loops. Per-definition by-out records store start-of-draft deltas; legacy cwd stamps migrate into by-out before overwrite (with session reconstruction when the old format only kept the last stamp). Lazy migration on read for upgraded projects. Manual loops in a by-out project stay empty unless stamped for that definition file.