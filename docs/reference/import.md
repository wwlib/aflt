# Import

[← README](../../README.md)

See also: [engines](engines.md) (where each engine stores chats), [setup §3.8 work Mac with Copilot CLI](../SETUP.md), [tutorial 02 — first session and run](../tutorial/02-first-run.md).

## Import

```bash
aflt import                          # default engine path (cursor → ~/.cursor/chats)
aflt import cursor                   # always Cursor store
aflt import copilot                  # list ~/.copilot/session-state
aflt import copilot <uuid|prefix>…   # register; --title (single id), --tag, --cwd, --limit,
                                   # --json, --all, --dry-run, --allow-missing, -i|--pick
```
