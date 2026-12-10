import type {
  Command,
  MemoryEntry,
  ModelInfo,
  ModelProfile,
  ModelRef,
  ProbeResult,
  ProviderInfo,
  ProviderProfile,
  Session,
  SessionEvent,
  TaskInfo,
  TaskResult,
  ToolCallRecord,
} from "./types.js";

// Runtime validation for values that cross a transport boundary.
const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;
const identifier = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0;
const strings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((s) => typeof s === "string");
const count = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0;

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

const optional = <T>(v: unknown, check: (v: unknown) => v is T) =>
  v === undefined || check(v);
const text = (v: unknown): v is string => typeof v === "string";
const flag = (v: unknown): v is boolean => typeof v === "boolean";
const positive = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const modalities = (v: unknown): v is ("text" | "image")[] =>
  Array.isArray(v) && v.every((m) => m === "text" || m === "image");
const kinds = ["builtin", "openai-compatible", "anthropic-compatible"];
const failures = [
  "permission_required",
  "blocked_by_cors",
  "blocked_by_csp",
  "unreachable",
  "unauthorized",
  "model_not_found",
  "rate_limited",
  "bad_response",
];

export function isModelRef(m: unknown): m is ModelRef {
  return record(m) && identifier(m.providerId) && identifier(m.modelId);
}

function isModelProfile(m: unknown): m is ModelProfile {
  return (
    record(m) &&
    identifier(m.id) &&
    optional(m.name, text) &&
    optional(m.contextWindow, positive) &&
    optional(m.maxTokens, positive) &&
    optional(m.input, modalities) &&
    optional(m.reasoning, flag)
  );
}

/** Checks the shape only. Whether the host can use the profile is the host's call. */
export function isProviderProfile(p: unknown): p is ProviderProfile {
  return (
    record(p) &&
    typeof p.id === "string" &&
    /^[a-z0-9][a-z0-9._-]{0,63}$/.test(p.id) &&
    identifier(p.name) &&
    kinds.includes(p.kind as string) &&
    optional(p.builtin, identifier) &&
    optional(p.baseUrl, identifier) &&
    (p.headers === undefined ||
      (record(p.headers) && Object.values(p.headers).every(text))) &&
    Array.isArray(p.models) &&
    p.models.every(isModelProfile)
  );
}

export function isProviderInfo(p: unknown): p is ProviderInfo {
  return (
    isProviderProfile(p) &&
    "credential" in p &&
    record(p.credential) &&
    flag(p.credential.configured) &&
    (p.credential.type === undefined ||
      p.credential.type === "api_key" ||
      p.credential.type === "oauth")
  );
}

export function isModelInfo(m: unknown): m is ModelInfo {
  return (
    record(m) &&
    identifier(m.providerId) &&
    identifier(m.id) &&
    text(m.name) &&
    positive(m.contextWindow) &&
    positive(m.maxTokens) &&
    modalities(m.input) &&
    flag(m.reasoning) &&
    flag(m.isDefault)
  );
}

export function isProbeResult(r: unknown): r is ProbeResult {
  if (!record(r)) return false;
  if (r.ok === true) return count(r.latencyMs);
  return (
    r.ok === false &&
    failures.includes(r.reason as string) &&
    optional(r.status, count) &&
    text(r.detail)
  );
}

export function isCommand(c: unknown): c is Command {
  if (!record(c) || c.v !== 1) return false;
  switch (c.type) {
    case "session.create":
    case "session.list":
    case "task.list":
    case "provider.list":
    case "model.default":
      return true;
    case "session.get":
      return identifier(c.sessionId);
    case "run.start":
      return (
        identifier(c.sessionId) &&
        identifier(c.requestId) &&
        identifier(c.input) &&
        optional(c.model, isModelRef)
      );
    case "provider.put":
      return isProviderProfile(c.provider);
    case "provider.delete":
    case "credential.clear":
      return identifier(c.providerId);
    case "provider.test":
      return identifier(c.providerId) && optional(c.modelId, identifier);
    case "credential.set":
      return identifier(c.providerId) && identifier(c.apiKey);
    case "model.list":
      return optional(c.providerId, identifier) && optional(c.refresh, flag);
    case "model.setDefault":
      return c.model === null || isModelRef(c.model);
    case "run.cancel":
      return identifier(c.runId);
    case "task.run":
      return identifier(c.id) && identifier(c.name);
    case "task.cancel":
      return identifier(c.id);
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

const schema = (v: unknown) => v === undefined || record(v);

export function isTaskInfo(t: unknown): t is TaskInfo {
  return (
    record(t) &&
    identifier(t.name) &&
    (t.description === undefined || typeof t.description === "string") &&
    schema(t.inputSchema) &&
    schema(t.outputSchema)
  );
}

/** `output` is whatever the task produced, so only its presence is checked. */
export function isTaskResult(r: unknown): r is TaskResult {
  return (
    record(r) &&
    identifier(r.id) &&
    identifier(r.name) &&
    "output" in r &&
    typeof r.text === "string" &&
    count(r.requests) &&
    typeof r.truncated === "boolean" &&
    Array.isArray(r.tools) &&
    r.tools.every(isToolCall) &&
    record(r.usage) &&
    count(r.usage.input) &&
    count(r.usage.output) &&
    count(r.usage.cacheRead) &&
    count(r.usage.cacheWrite) &&
    count(r.usage.totalTokens)
  );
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
        (s.run.error === undefined || typeof s.run.error === "string"))) &&
    optional(s.model, isModelRef)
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
