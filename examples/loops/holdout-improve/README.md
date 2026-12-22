# Two-loop holdout improve example

Minimal **builder + improving** pair for sealed holdout evaluation.

1. Copy this folder into an empty git repo (or use `projectsDir` from the wizard recipe `holdout-improve-example`).
2. Run the **builder** loop (`holdout-builder.json`) in its own space to mint and seal holdout cases.
3. Run the **improving** loop (`holdout-improve.json`) with `holdout` report-only scoring on dev.

See [docs/how-to/holdout-evaluation.md](../../../docs/how-to/holdout-evaluation.md).

```bash
# After sealing holdout under ./holdout in the project:
aflt --space my-space loop validate examples/loops/holdout-improve/holdout-improve.json
aflt --space my-space loop run path/to/your-copy/holdout-improve.json --dry-run
```

The improving definition uses `waitFor` on a path the builder updates and a `holdout.scorer` outside the repo pattern from the how-to.