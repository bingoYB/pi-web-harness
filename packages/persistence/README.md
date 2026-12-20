# @pi-web-harness/persistence

Storage behind one `Store` interface: sessions, long-term memory, provider
profiles, sealed credentials and settings.

```ts
import {
  createCredentialVault,
  createIndexedDBStore,
  createMemoryStore,
} from "@pi-web-harness/persistence";

const durable = createIndexedDBStore("my-app-agent");
const ephemeral = createMemoryStore();
```

| Implementation               | Use                                                             |
| ---------------------------- | --------------------------------------------------------------- |
| `createIndexedDBStore(name)` | Durable. Hosts that open the same database name share sessions. |
| `createMemoryStore()`        | Process-local. For tests and throwaway hosts.                   |

An adapter opens the IndexedDB store itself, from its `databaseName`, and a
provider registry keeps its data in the store of its host. An application
needs this package only to create a store of its own.

A session is stored as separate records: the session itself, its messages, its
model history, its runs and its admission records. `store.read(id, work)` and
`store.write(id, work)` run `work` inside one transaction over them:

```ts
await store.write(sessionId, async (tx) => {
  const session = await tx.session();
  tx.putMessage(session.messageCount, message);
  tx.putSession({ ...session, messageCount: session.messageCount + 1 });
});
```

A `write` stores all of what `work` put, or nothing if it throws. The runtime
host relies on this for run admission and ownership checks, so a custom store
must keep that guarantee. Inside `work`, await only the calls of `tx`: an
IndexedDB transaction ends when control returns to the event loop with no
request pending.

`store.list({ limit, cursor })` returns session records newest first, and
`store.findRun(runId)` finds a run without reading sessions. A write that the
browser refuses for lack of space rejects with code `STORAGE_QUOTA`.

## Schema

The IndexedDB schema is a list of migration steps. A database of any older
version runs the steps it has not seen, so a v0.1 or v0.2 database opens with
its data intact. Step 3 splits each session record into one record per message,
history entry, run and admission record. `SCHEMA_VERSION` is the version this build reads and writes. A change to
the schema is a new step, never an edit to a released one.

## Credential vault

```ts
const vault = createCredentialVault(store);

await vault.modify("openai", async () => ({ type: "api_key", key }));
await vault.list(); // [{ providerId: "openai", type: "api_key" }]
```

The vault keeps one credential per provider id in the store, encrypted with
AES-GCM. It has the shape of pi-ai's `CredentialStore`, and the provider
registry in `@pi-web-harness/model-pi-ai` uses it.

- The wrapping key is created as non-extractable and kept in the same database.
  With `{ passphrase }` it is derived with PBKDF2 instead and kept in memory
  only.
- `modify` is the only write path. It is a read-modify-write under a Web Lock,
  so tabs cannot overwrite each other.
- A record is bound to its provider id and cannot be read under another one.

Encryption at rest keeps keys out of storage inspectors and exports. It does not
protect them from script running in the same origin, nor, without a passphrase,
from someone who can read the browser profile.

Part of [Pi Web Harness](../../README.md). See the [architecture](../../docs/architecture.md) for how the packages fit together.
