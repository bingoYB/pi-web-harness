# Releasing

Nothing in this repository publishes by itself. A release is three decisions
that a maintainer makes, in order.

## Before the first release

- **The npm scope.** The packages are named `@pi-web-harness/*`. Publishing needs an
  npm organization of that name which you control. If the name is taken, the
  packages have to be renamed before anything is published, and that is a
  change to every import in the documentation.
- **A token.** The release workflow reads `NPM_TOKEN` from the repository's
  secrets: an npm automation token that may publish to the scope.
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
   packages whose version is not on npm yet, with provenance, tags the commit
   and pushes the tags.

## After a bad release

A published version cannot be replaced. Deprecate it with `npm deprecate` and
publish a fixed patch version. Do not unpublish: other people's lockfiles may
already name it.

## What has not been exercised

The release workflow has never run: it needs the npm scope and the token. Its
checking steps are the same commands that run locally and in CI. The publishing
step is `changeset publish`, as changesets documents it, and is untested here.
