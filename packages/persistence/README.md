# @pi-web/persistence

Storage behind one `Store` interface: sessions, long-term memory, provider
profiles, sealed credentials and settings.

```ts
import {
  createCredentialVault,
  createIndexedDBStore,
  createMemoryStore,
} from "@pi-web/persistence";

const durable = createIndexedDBStore("my-app-agent");
const ephemeral = createMemoryStore();
```

| Implementation               | Use                                                             |
| ---------------------------- | --------------------------------------------------------------- |
| `createIndexedDBStore(name)` | Durable. Hosts that open the same database name share sessions. |
| `createMemoryStore()`        | Process-local. For tests and throwaway hosts.                   |

`Store.update(id, change)` runs a synchronous callback inside one transaction.
The runtime host relies on this for run admission and ownership checks, so a
custom store must keep that guarantee.

## Schema

The IndexedDB schema is a list of migration steps. A database of any older
version runs the steps it has not seen, so a v0.1 database opens with its data
intact. `SCHEMA_VERSION` is the version this build reads and writes. A change to
the schema is a new step, never an edit to a released one.

## Credential vault

```ts
const vault = createCredentialVault(store);

await vault.modify("openai", async () => ({ type: "api_key", key }));
await vault.list(); // [{ providerId: "openai", type: "api_key" }]
```

The vault keeps one credential per provider id in the store, encrypted with
AES-GCM. It has the shape of pi-ai's `CredentialStore`, and the provider
registry in `@pi-web/model-pi-ai` uses it.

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
