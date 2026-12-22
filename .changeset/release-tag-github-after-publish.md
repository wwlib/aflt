---
"@wwlib/aflt": patch
---

After a successful npm publish from the Release workflow, push the matching `v*` git tag and create a GitHub release marked Latest (skipped when publish was skipped or only a version PR was opened).