---
"@wwlib/aflt": patch
---

Loops now detect when an agent commits during a phase step, surface it in status and making-of, prepend the same "do not commit" guardrail to first-attempt prompts as fix attempts, and fold local-only agent commits back before `onPass: "commit"` so verified commits and `commitGate` enforcement stay correct. Fixes #132.