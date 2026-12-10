import type { MemoryEntry, ProviderProfile, Session } from "@pi-web/protocol";

/** Everything a host persists for one session. */
export interface SessionRecord {
  /** The client-visible projection. */
  snapshot: Session;
  /** Admitted `run.start` requests, kept so that a retried request maps to its run. */
  requests: { key: string; runId: string; input: string }[];
  /** Model history as pi-agent-core messages. Committed at completed run boundaries. */
  transcript: unknown[];
}

export interface SessionStore {
  create(): Promise<SessionRecord>;
  get(id: string): Promise<SessionRecord>;
  list(): Promise<SessionRecord[]>;
  /** The callback is synchronous. Its read and write share one transaction. */
  update(
    id: string,
    change: (record: SessionRecord) => void,
  ): Promise<SessionRecord>;
}

export interface MemoryStore {
  put(entry: MemoryEntry): Promise<void>;
  search(scope: string, query: string, tags: string[]): Promise<MemoryEntry[]>;
  delete(scope: string, id: string): Promise<void>;
}

/** Structured-clone values under string keys. */
export interface KeyValueStore<T = unknown> {
  get(key: string): Promise<T | undefined>;
  entries(): Promise<[key: string, value: T][]>;
  set(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface Store extends SessionStore {
  /** Identifies the database. Locks that guard its contents are named after it. */
  name: string;
  memory: MemoryStore;
  /** Provider profiles by provider id. */
  providers: KeyValueStore<ProviderProfile>;
  /** Sealed credentials by provider id. Read and write them through a credential vault. */
  credentials: KeyValueStore;
  /** Small host settings, such as the default model. */
  settings: KeyValueStore;
}
