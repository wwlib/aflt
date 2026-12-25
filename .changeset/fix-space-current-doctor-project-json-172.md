---
"@wwlib/aflt": patch
---

Fix `aflt space current` and `aflt doctor` so they honor a project's `.agentfleet.json` `space` the same way as `aflt ls`, without changing `--space` precedence or behavior when no project space is recorded.