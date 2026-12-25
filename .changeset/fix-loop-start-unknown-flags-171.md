---
"@wwlib/aflt": patch
---

`aflt loop start` now rejects unknown flags (including `--dry-run`) with a clear error and hint toward `loop run --dry-run` or `loop validate`, instead of silently starting a background runner (#171).