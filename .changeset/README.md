# Changesets

We use [Changesets](https://github.com/changesets/changesets) to manage releases and changelogs.

## Contributors

When your PR includes a **user-visible** change (CLI behavior, docs shipped in the npm package, breaking fixes consumers will notice):

1. Run `npm run changeset` from the repo root (or add a file under `.changeset/` manually).
2. Pick the bump type:
   - **patch** — bug fixes
   - **minor** — backward-compatible features
   - **major** — breaking changes (**also** needs `needs-andrew` approval per [GOVERNANCE.md](../GOVERNANCE.md))
3. Write a short summary (becomes the changelog entry).

Doc-only changes that are not published in the npm tarball may skip a changeset but should still update [CHANGELOG.md](../CHANGELOG.md) `## Unreleased` per [RELEASING.md](../RELEASING.md).

## Maintainers / release bot

On merge to `main`, the **Release** workflow opens a “Version packages” PR or publishes to npm when versions are consumed. Publishing uses **npm trusted publishing (OIDC)** — no `NPM_TOKEN` secret in GitHub.