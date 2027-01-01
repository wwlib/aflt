---
"@wwlib/aflt": patch
---

Grok CLI 2.x `[unified]`: auto-trust only the fleet space `results/` directory (via `grok --trust` with cwd set to that folder) so headless Cursor-engine sessions work in new spaces without trusting `--add-dir` paths. Legacy `cursor-agent` unchanged. Fixes #183.