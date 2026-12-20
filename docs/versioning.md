# Versions and compatibility

**English** · [简体中文](./versioning.zh-CN.md)

What stays the same from one release to the next, what may change, and how you
find out. It applies from version 1.0.0. Before that, anything may change.

Which model endpoints and browsers were checked is a different question, in
[compatibility.md](./compatibility.md).

## One version for all packages

Every `@pi-web-harness/*` package is released together and carries the same version.
They speak one protocol and are tested as one set, so use the same version of
all of them. A package depends on the others by a caret range (`^1.2.0`), so a
package manager installs one copy of each.

The version follows [semantic versioning](https://semver.org/):

| Release | May contain                                                                |
| ------- | -------------------------------------------------------------------------- |
| Patch   | Fixes. No change to the public API, the protocol or the stored data.       |
| Minor   | Additions, as described below. A new database version, with its migration. |
| Major   | Anything, with a migration guide in the changelog                          |

## The public API

The public API of a package is what its entry points export. It is written out
in [docs/api](./api), one file per package, generated from the build. CI fails
when the build and those files differ, so a change to the public API is always
a change to a file a reviewer sees.

**A breaking change**, which needs a major release:

- Removing or renaming an export, an entry point, an option or a field
- Requiring something that was optional, or accepting less than before
- Changing what a call does in a way that code written for the old behaviour
  would get wrong. A changed default counts.
- Raising the lowest supported version of Node, of React, or of a browser
- An upgrade of a pi package that changes a type which appears in the API

**An addition**, which a minor release may make:

- A new export, entry point, option or optional field
- A new member of one of the open unions below
- A new label in the catalog, a new CSS custom property

**Open unions.** These grow in minor releases, so code that reads them needs a
branch for what it does not know:

| Union                             | A minor release may add      |
| --------------------------------- | ---------------------------- |
| `HarnessEvent`, `SessionEvent`    | A kind of event              |
| `Part`                            | A kind of message part       |
| `ErrorCode`, `RunErrorCode`       | An error code                |
| `ProbeFailure`                    | A reason a connection failed |
| `ProviderKind`                    | A kind of endpoint           |
| `HostInfo.capabilities`           | A capability                 |
| `TraceEvent`                      | A type of trace event        |
| `Command`, for a custom transport | A command                    |
| `LabelKey`, for a custom language | A label                      |

What a build does with what it does not know is tested. A message with a part
of an unknown kind is accepted, and the chat app draws the parts it knows. An
event of an unknown kind is dropped where it arrives, which the client sees as
a gap in the session's sequence when the next event comes, and repairs by
loading the session. A failed connection test with an unknown reason is shown
with the detail it carries.

Everything else that is a fixed list is closed: `RunStatus`, `ToolStatus`, the
roles of a message, the image types. A new member there is a breaking change.

**Not part of the public API**, and free to change in any release:

- Anything that is not exported from an entry point, and the layout of `dist`.
  Import from the package or one of its documented subpaths, never from a file
  inside it.
- The class names of the chat app (`pi-*`) and its `data-testid` attributes.
  Style it through the custom properties that
  [packages/ui-react](../packages/ui-react) documents.
- The text of an error message and of a log line. Error codes are stable.
- The text of the labels in the catalog, in either language
- What the host tells the model in its own words: the notes about an
  interrupted run, a summary, a refused block
- How records are laid out in IndexedDB. Use the `Store` interface.
- The examples, the tests and the scripts of this repository

## The protocol

Client and host exchange commands and events. Every command carries the
protocol version, which is `2` in the 1.x releases.

- **Within a major version the protocol only grows.** A minor release may add a
  command, an optional field, a kind of event or a capability. It does not
  remove or change one.
- **A client older than its host works.** It does not send what it does not
  know, and it ignores what it does not know.
- **A client newer than its host asks first.** `client.hello()` lists the
  host's `capabilities`. A command the host does not know is answered with
  `INVALID_COMMAND`. The capabilities of 1.0 are `task-progress`, `approvals`,
  `provided-tools`, `steering`, `resume`, `compaction` and `images`, with
  `providers` and `tasks` on a host that has them.
- **Another protocol version is refused**, with `UNSUPPORTED_VERSION` and a
  message that says to reload. This happens when an extension is updated while
  one of its pages is open, or when a tab is left on an old build.
- **The wire is part of the protocol.** `WireMessage`, what `serveWire` and
  `connectWire` exchange over a port or a channel of your own, keeps its shapes
  for as long as the protocol version does.

In a web application, client and host are in one bundle and always match. The
cases above are an extension page that outlived an update, tabs on different
builds, and a host in a SharedWorker that an older tab still holds.

Tabs that share a database find each other on a `BroadcastChannel` whose name
includes the protocol version. Tabs that speak different protocol versions do
not exchange events. Each still reads and writes the same store.

## Stored data

The IndexedDB database has a version of its own, which is `4` in 1.0.

- **A newer build converts an older database** when it opens it, in one
  transaction: all of it or none. The steps for every version since 0.1 stay in
  the code for the whole 1.x line.
- **A database is never converted back.** A build from before a new database
  version cannot open the converted database. So a release that changes the
  database version says so in its notes, is never a patch release, and cannot
  be rolled back once users have opened it.
- **Sealed keys stay readable.** A key sealed by a 1.x release is read by every
  later 1.x release.
- **A custom `Store`** implements a public interface. A new required method is
  a breaking change. An optional one is an addition.

Sessions, messages and settings written by 1.0 are read by every 1.x release.

## What the packages depend on

- **pi.** `@earendil-works/pi-agent-core`, `pi-ai` and `pi-schema` are pinned to
  exact versions. A tool is a pi `AgentTool` and a model is a pi `Model`, so
  their types are part of this API. A pi upgrade arrives in a minor release when
  those types are unchanged for you, and in a major release when they are not.
- **React.** `@pi-web-harness/ui-react` and `@pi-web-harness/a2ui` take React 18 or 19 as a
  peer dependency. The tests run on React 19. `@pi-web-harness/chat` carries its own
  React and needs none.
- **A2UI.** `@pi-web-harness/a2ui` is pinned to exact versions of the A2UI packages,
  whose specification is at 1.0 and whose packages are not. An upgrade that
  changes what a model has to write arrives in a major release.
- **Node.** 22.19 or later, for building and for the tests. The packages are
  written for browsers. The ones without a user interface also load in Node.

## How a change is announced

- [CHANGELOG.md](../CHANGELOG.md) at the root says what changed for the people
  who use the packages, with what to do about a breaking change.
- Each package has a `CHANGELOG.md` of its own, written by the release tooling.
- A deprecation is announced in a minor release, with a `@deprecated` note that
  names the replacement, and removed in the next major release at the earliest.

## What this policy has not been tested against

No release has been published, so nothing here has met a real upgrade. The
mechanisms exist and are tested: the migration steps against databases of every
earlier version, a command of another protocol version, a client that misses an
event, a message with a part of an unknown kind. Whether the policy is
comfortable to live with will show with the first minor release.
