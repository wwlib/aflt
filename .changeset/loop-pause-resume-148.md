---
"@wwlib/aflt": patch
---

Loop pause, stop, and needs-human during a phase no longer discard a completed agent run or eval: the runner records the run and sets `step=eval` before parking, scores eval and applies `onPass` before parking after a passing eval, and resume continues at eval instead of re-running the prompt. Fixes #148.