import type {
  MemoryEntry,
  Message,
  ModelRef,
  ProviderProfile,
  Run,
} from "@pi-web-harness/protocol";

/**
 * One session as the store keeps it. Its messages, model history, runs and
 * admission records live in stores of their own, so a change to one of them
 * never rewrites the rest.
 */
export interface SessionRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** The sequence at which the persisted state was current. */
  sequence: number;
  /**
   * High-water mark. The host that owns a run numbers events up to here
   * without writing, so whoever writes next must start above it. Never below
   * `sequence`.
   */
  reserved: number;
  /** The current run, or the last one. */
  run: Run | null;
  /** The model of the last run. Absent when it ran on the host's own model. */
  model?: ModelRef;
  messageCount: number;
  entryCount: number;
  /** Where the records of `run` begin, so that closing it reads only its own. */
  runStart?: { message: number; entry: number };
  /**
   * Set once the first part of the history was summarized for the model. The
   * model reads `summary` and then the history from `entry` on. The transcript
   * and the stored history keep everything.
   */
  compaction?: { entry: number; summary: string; createdAt: number };
  /**
   * Input that was admitted into the run in progress and that the model has
   * not read yet, in the form the history stores. It is in the transcript
   * already. It joins the history when the model reads it, or when the run
   * ends or is found without an owner, so that it is never lost.
   */
  pending?: { id: string; message: unknown }[];
  /**
   * The application's own data for the session, by key: JSON values that its
   * tools wrote, such as the filters of a search. Clients never see it. It is
   * deleted with the session.
   */
  data?: Record<string, unknown>;
}

/** One message of the model-facing history. Append-only. */
export interface HistoryEntry {
  runId?: string;
  /** A pi-agent-core message. The store does not look inside. */
  message: unknown;
}

/** An admitted `run.start`, kept so that a retried request maps to its run. */
/** A file the user attached to an input. `data` is its content in base64. */
export interface AttachmentRecord {
  id: string;
  mediaType: string;
  name?: string;
  /** The size of the content in bytes. */
  size: number;
  data: string;
}

export interface RequestRecord {
  requestId: string;
  runId: string;
  input: string;
  createdAt: number;
}

export interface SessionReader {
  /** Rejects with `SESSION_NOT_FOUND` when the session does not exist. */
  session(): Promise<SessionRecord>;
  /** Display messages in order, from index `from` on. */
  messages(from?: number): Promise<Message[]>;
  /** Model history in order, from index `from` on. */
  entries(from?: number): Promise<HistoryEntry[]>;
  request(requestId: string): Promise<RequestRecord | undefined>;
  attachment(id: string): Promise<AttachmentRecord | undefined>;
}

export interface SessionWriter extends SessionReader {
  putSession(record: SessionRecord): void;
  putMessage(index: number, message: Message): void;
  putEntry(index: number, entry: HistoryEntry): void;
  putRequest(record: RequestRecord): void;
  putAttachment(record: AttachmentRecord): void;
  /** Forget the admission records created before `time`. */
  expireRequests(time: number): Promise<void>;
  /** Record a run so that it can be found by its id. */
  putRun(run: Run): void;
  /** Delete the session and everything it owns. */
  remove(): void;
}

export interface SessionStore {
  create(): Promise<SessionRecord>;
  /** Newest `updatedAt` first. `cursor` is the `nextCursor` of the page before. */
  list(options?: {
    limit?: number;
    cursor?: string;
  }): Promise<{ sessions: SessionRecord[]; nextCursor?: string }>;
  /** Read one session's records as they are at one moment. */
  read<T>(
    sessionId: string,
    work: (tx: SessionReader) => Promise<T>,
  ): Promise<T>;
  /**
   * Change one session's records in one transaction: all of it is stored, or
   * none. Inside `work`, await nothing but the calls of `tx`. An IndexedDB
   * transaction commits as soon as it is left idle, and a write after that is
   * lost.
   */
  write<T>(
    sessionId: string,
    work: (tx: SessionWriter) => Promise<T>,
  ): Promise<T>;
  /** Which session a run belongs to, without scanning sessions. */
  findRun(runId: string): Promise<{ sessionId: string; run: Run } | undefined>;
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
