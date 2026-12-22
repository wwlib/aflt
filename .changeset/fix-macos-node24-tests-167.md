---
"@wwlib/aflt": patch
---

Fix two hermetic tests that failed on macOS with Node 24 when global git sets `safe.bareRepository=explicit` or when cleanup removed a dangling `results` symlink target before unlinking the link (#167).