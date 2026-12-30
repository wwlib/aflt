---
"@wwlib/aflt": patch
---

`aflt loop status` reports `budget.maxTokens` honestly in `--json` and text: cap versus used, overrun amount, cache-read versus fresh input/output breakdown, and that the cap is checked between agent runs (#177).