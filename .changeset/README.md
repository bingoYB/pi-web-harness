# Changesets

A change that users of a package will notice comes with a changeset: a small
file in this folder that names the packages and says what changed, in words
for the people who use them.

```sh
pnpm changeset
```

Every `@pi-web-harness/*` package is released together and carries the same version,
because they speak one protocol and are tested as one set. So a changeset bumps
all of them, by the largest bump any of them needs.

How a release is cut is in [RELEASING.md](../RELEASING.md). What counts as a
breaking change is in [docs/versioning.md](../docs/versioning.md).
