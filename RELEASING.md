# Releasing

Nothing in this repository publishes by itself. A release is three decisions
that a maintainer makes, in order.

## What publishing needs

- **The npm scope.** The packages are named `@pi-web-harness/*`, after the npm
  organization the maintainer owns. `@pi-web` was taken.
- **A token.** The release workflow reads `NPM_TOKEN` from the repository's
  secrets: an npm granular access token that may read and write the scope and
  bypasses two-factor authentication. Without the bypass npm asks for a
  one-time password, which the workflow cannot give. npm ends such tokens on
  2027-02-28, so set up trusted publishing on npm before the next release.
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
   packages whose version is not on npm yet, tags the commit and pushes the
   tags.

## After a bad release

A published version cannot be replaced. Deprecate it with `npm deprecate` and
publish a fixed patch version. Do not unpublish: other people's lockfiles may
already name it.

## The first release

The workflow published 1.0.0 on 2026-12-20. Two steps did not do what this file
said they would:

- **Tags.** `changeset publish` makes lightweight tags, which
  `git push --follow-tags` leaves behind. They were pushed by hand, and the
  workflow now runs `git push origin --tags`.
- **Provenance.** `NPM_CONFIG_PROVENANCE` was set, but the archives carry no
  provenance statement, and why is not known yet. Trusted publishing attaches
  one by itself.

npm also lists a `0.0.0-stage` version for every package, which it added when it
created the package.
