---
"@wwlib/aflt": patch
---

`aflt loop run` phase progress lines now show both per-phase active time and loop-cumulative active time (`· phase 14m50s · loop 42m41s`), with per-phase timing stored on loop state and reconstructed from history for older state files. Fixes #151.