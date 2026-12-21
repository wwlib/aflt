# Releasing aflt

aflt follows [Semantic Versioning](https://semver.org/).

| Bump | When | Example |
|------|------|---------|
| patch | Bug fixes only | 1.4.0 → 1.4.1 |
| minor | New, backward-compatible features | 1.4.1 → 1.5.0 |
| major | Breaking changes: removed/renamed commands or flags, incompatible registry/config formats | 1.5.0 → 2.0.0 |

## Day to day

- Every merged change adds a line under `## Unreleased` in `CHANGELOG.md`.
- Feature branches never bump `package.json`.

## Cutting a release

1. On a clean, up-to-date `main`, run the full suite: `npm test`.
2. In `CHANGELOG.md`, rename `## Unreleased` to `## X.Y.Z (YYYY-MM-DD)` and add a fresh empty `## Unreleased` above it.
3. Commit the changelog: `git commit -am "docs: changelog for X.Y.Z"`.
4. Bump and tag: `npm version patch|minor|major -m "release: v%s"` (updates `package.json`, commits, and creates tag `vX.Y.Z`).
5. Push: `git push origin main --follow-tags`.
6. Create the GitHub release from the tag, using the changelog section as notes:
   `gh release create vX.Y.Z --title vX.Y.Z --notes-file <section.md>`.
7. Publish to npm: `npm publish --access public` (the package is `@wwlib/aflt`; `publishConfig.access` is `public`).

Installed commands link straight to the checkout, so `git pull` on each machine picks up a release; confirm with `aflt --version`.

## Changesets and CI publish (preferred)

After the autonomous OSS setup on `main`:

1. Contributors add a **changeset** on feature PRs when the change is user-visible (`npm run changeset`). See `.changeset/README.md` and [GOVERNANCE.md](GOVERNANCE.md).
2. Merging to `main` runs the **Release** workflow (`.github/workflows/release.yml`): it opens a “Version packages” PR that bumps `package.json` and folds changesets into `CHANGELOG.md`, or publishes to npm when that PR is merged and versions are ready.
3. Publishing uses **npm trusted publishing (OIDC)** from GitHub Actions — no long-lived `NPM_TOKEN` in the repository. Andrew configures the trusted publisher on [npmjs.com](https://www.npmjs.com/) for `@wwlib/aflt` and this workflow.
4. The legacy **tag** path still works: push `vX.Y.Z` and `.github/workflows/publish-npm-tag.yml` runs tests and `npm publish --provenance --access public`.

Day-to-day changelog lines under `## Unreleased` remain the project habit; Changesets aggregate them at release time.
