---
"@wwlib/aflt": patch
---

Fix loop check commands falsely flagged as reading paths outside the project when grep, awk, or sed patterns contain slash paths or regexes (#186).