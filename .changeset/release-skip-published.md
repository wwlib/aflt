---
"@wwlib/aflt": patch
---

Fix Release workflow so merges to `main` with no pending changeset skip npm publish when `package.json` version is already on the registry (avoids OIDC publish failing on duplicate version).