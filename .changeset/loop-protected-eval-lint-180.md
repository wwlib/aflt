---
"@wwlib/aflt": patch
---

`aflt loop validate` and `aflt loop run --dry-run` warn when protected eval scripts reference semver literals that do not match the loop's inferred target version (from phase ids, goal, or script names) without executing those scripts. Protected-path guard failures append a short diff summary (line deltas and a capped excerpt) to the failure message, status, and history (#180).