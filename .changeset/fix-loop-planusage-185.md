---
"@wwlib/aflt": patch
---

Fix `aflt loop status` attributing another loop's plan-writing (`loop init`) usage as this loop's `planUsage` when a space holds multiple loops. Per-definition by-out records store start-of-draft usage deltas (failed or aborted drafts do not inflate the next success). Legacy loops match only via stamp `out` on the definition; manual loops in a by-out project stay empty; legacy usage is capped at the pre-upgrade baseline when the session later gains by-out drafts. Accuracy follows the engine rollup (weaker wins when mixed).