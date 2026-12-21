---
"@wwlib/aflt": minor
---

Deprecate per-session soft archive (`aflt archive` / `aflt unarchive` and dashboard/live-view hide actions) in favor of restorable `aflt space archive` zips. Add `aflt space rehome --archived` and `aflt space archive <space> --project NAME`, and purge legacy fleet-root handoff paths when deleting from a named space.