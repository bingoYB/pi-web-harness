export type RunStatus =
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted";
export interface ToolCallRecord {
  id: string;
  name: string;
  status: "running" | "completed" | "failed" | "unknown";
}
export interface Run {
  id: string;
  status: RunStatus;
  error?: string;
  tools?: ToolCallRecord[];
}
export interface Message {
  role: "user" | "assistant" | "tool";
  text: string;
}
export interface Session {
  id: string;
  sequence: number;
  messages: Message[];
  run: Run | null;
}
export interface MemoryEntry {
  id: string;
  scope: string;
  text: string;
  tags: string[];
}
export interface SessionEvent {
  kind: "snapshot";
  sequence: number;
  sessionId: string;
  snapshot: Session;
}
export type Command = { v: 1 } & (
  | { type: "session.create" | "session.list" }
  | { type: "session.get"; sessionId: string }
  | { type: "run.start"; sessionId: string; requestId: string; input: string }
  | { type: "run.cancel"; runId: string }
  | { type: "memory.put"; entry: MemoryEntry }
  | { type: "memory.search"; scope: string; query: string; tags: string[] }
  | { type: "memory.delete"; scope: string; id: string }
);
export interface ClientTransport {
  request(command: Command): Promise<unknown>;
  subscribe(listener: (event: SessionEvent) => void): () => void;
}
export class HarnessError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "HarnessError";
  }
}
const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;
const identifier = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0;
const strings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((s) => typeof s === "string");
export function isMemoryEntry(e: unknown): e is MemoryEntry {
  return (
    record(e) &&
    identifier(e.scope) &&
    identifier(e.id) &&
    identifier(e.text) &&
    strings(e.tags)
  );
}
function isToolCall(t: unknown): t is ToolCallRecord {
  return (
    record(t) &&
    identifier(t.id) &&
    identifier(t.name) &&
    (t.status === "running" ||
      t.status === "completed" ||
      t.status === "failed" ||
      t.status === "unknown")
  );
}
export function isCommand(c: unknown): c is Command {
  if (!record(c) || c.v !== 1) return false;
  switch (c.type) {
    case "session.create":
    case "session.list":
      return true;
    case "session.get":
      return identifier(c.sessionId);
    case "run.start":
      return (
        identifier(c.sessionId) &&
        identifier(c.requestId) &&
        identifier(c.input)
      );
    case "run.cancel":
      return identifier(c.runId);
    case "memory.search":
      return (
        identifier(c.scope) && typeof c.query === "string" && strings(c.tags)
      );
    case "memory.delete":
      return identifier(c.scope) && identifier(c.id);
    case "memory.put":
      return isMemoryEntry(c.entry);
    default:
      return false;
  }
}
export function isSession(s: unknown): s is Session {
  return (
    record(s) &&
    identifier(s.id) &&
    Number.isSafeInteger(s.sequence) &&
    Array.isArray(s.messages) &&
    s.messages.every(
      (m) =>
        record(m) &&
        (m.role === "user" || m.role === "assistant" || m.role === "tool") &&
        typeof m.text === "string",
    ) &&
    (s.run === null ||
      (record(s.run) &&
        identifier(s.run.id) &&
        typeof s.run.status === "string" &&
        (s.run.tools === undefined ||
          (Array.isArray(s.run.tools) && s.run.tools.every(isToolCall))) &&
        ["running", "completed", "failed", "cancelled", "interrupted"].includes(
          s.run.status,
        ) &&
        (s.run.error === undefined || typeof s.run.error === "string")))
  );
}
export function isSessionEvent(e: unknown): e is SessionEvent {
  return (
    record(e) &&
    e.kind === "snapshot" &&
    isSession(e.snapshot) &&
    e.snapshot.id === e.sessionId &&
    e.snapshot.sequence === e.sequence
  );
}
