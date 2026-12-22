# Releasing

Nothing in this repository publishes by itself. A release is three decisions
that a maintainer makes, in order.

## What publishing needs

- **The npm scope.** The packages are named `@pi-web-harness/*`, after the npm
  organization the maintainer owns. `@pi-web` was taken.
- **Trusted publishing.** Every package names this repository and the
  workflow file `release.yml` as its trusted publisher, under Settings →
  Trusted publishing on the package's npm page. The workflow then publishes
  with the short-lived OIDC token GitHub gives the run, and no npm token is
  stored anywhere. The setting belongs to a package, so a package that is not
  on npm yet has none: its first version needs a granular token, as 1.0.0 did.
  A trusted publisher that is added and does not publish within two days
  expires; delete it and add it again.
- **A public repository.** npm signs provenance only for a package built from
  a public repository, and the workflow fails rather than publish without it.
- **What v1.0 promises.** Read [docs/versioning.md](./docs/versioning.md).
  The first release freezes the public API under it.

## Day to day

A change that users will notice comes with a changeset:

```sh
pnpm changeset
```

It asks which packages changed and how, and writes a file to `.changeset/`.
Commit it with the change. All `@pi-web-harness/*` packages are versioned together, so
the release takes the largest bump any changeset asks for.

## Cutting a release

1. **Write the versions.** On a branch:

   ```sh
   pnpm version-packages
   ```

   This consumes the changesets, sets every package's version, and writes each
   package's `CHANGELOG.md`. Move what `CHANGELOG.md` at the root lists under
   "Unreleased" to a heading for the version. Review, commit, and merge to
   `main`.

2. **Check what would be published.** Start the "Release" workflow on `main`
   with "Publish" off. It runs the whole check, packs every package, installs
   the tarballs into a project outside the workspace, type-checks and loads
   them there, and runs the browser test. Nothing is published.

   The same check runs locally:

   ```sh
   pnpm check
   ```

   ```sh
   pnpm check:packages
   ```

   ```sh
   pnpm test:browser
   ```

   The extension half of the browser test only runs locally, so run it there.

3. **Publish.** Start the workflow again with "Publish" on. It publishes the
   packages whose version is not on npm yet, each with a provenance
   statement, tags the commit and pushes the tags.

## After a bad release

A published version cannot be replaced. Deprecate it with `npm deprecate` and
publish a fixed patch version. Do not unpublish: other people's lockfiles may
already name it.

## The first releases

The workflow published 1.0.0 on 2026-12-20 and 1.0.1 on 2026-12-22. 1.0.1 has
the same code and exists to carry the provenance that 1.0.0 lacks. Two steps
did not do what this file said they would:

- **Tags.** The runner made none, for either release. `changeset publish`
  makes annotated tags, which need a committer, and the runner had no git
  identity. `git tag` failed, changesets ignored the failure and still
  printed "Created git tags", and the push found nothing to send. The tags
  were made and pushed by hand. The workflow now sets a committer before it
  publishes and fails when the commit has no tag.
- **Provenance.** The 1.0.0 archives carry none. The repository was private,
  and npm signs provenance only for public ones. pnpm 11 also ignored
  `NPM_CONFIG_PROVENANCE`, because it reads `pnpm_config_*` variables. 1.0.1
  was published from the public repository through trusted publishing, with
  `PNPM_CONFIG_PROVENANCE` set, and every archive carries a statement.

npm also lists a `0.0.0-stage` version for every package, which it added when it
created the package.
