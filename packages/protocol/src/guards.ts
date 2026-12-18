import {
  type A2uiCapabilities,
  type Approval,
  type Attachment,
  type Command,
  type HarnessEvent,
  type HostInfo,
  type ImageInput,
  type MemoryEntry,
  type Message,
  type ModelInfo,
  type ModelProfile,
  type ModelRef,
  type Part,
  PROTOCOL_VERSION,
  type ProbeResult,
  type ProviderInfo,
  type ProviderKind,
  type ProviderProfile,
  type Run,
  type Session,
  type SessionEvent,
  type SessionPage,
  type SessionSummary,
  type StorageUsage,
  type TaskEvent,
  type TaskInfo,
  type TaskResult,
  type ThinkingLevel,
  type ToolCallRecord,
  type ToolSpec,
  type Usage,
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

const isA2uiCapabilities = (a: unknown): a is A2uiCapabilities =>
  record(a) && strings(a.supportedCatalogIds);
const isA2uiInfo = (a: unknown): a is NonNullable<HostInfo["a2ui"]> =>
  record(a) && typeof a.version === "string" && strings(a.catalogIds);

export function isMemoryEntry(e: unknown): e is MemoryEntry {
  return (
    record(e) &&
    identifier(e.scope) &&
    identifier(e.id) &&
    identifier(e.text) &&
    strings(e.tags)
  );
}

const toolStatuses = ["pending", "running", "completed", "failed", "unknown"];

function isToolCall(t: unknown): t is ToolCallRecord {
  return (
    record(t) &&
    identifier(t.id) &&
    identifier(t.name) &&
    toolStatuses.includes(t.status as string)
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
/** A provider kind. The list is open: a newer host may report one this build does not know. */
const providerKind = (v: unknown): v is string =>
  typeof v === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(v);
const providerKinds = (v: unknown): v is ProviderKind[] =>
  Array.isArray(v) && v.every(providerKind);

// A record, so that a level added to the type has to be added here too.
const thinkingLevels: Record<ThinkingLevel, true> = {
  off: true,
  minimal: true,
  low: true,
  medium: true,
  high: true,
  xhigh: true,
  max: true,
};

/** One of the reasoning levels a host takes. */
export function isThinkingLevel(v: unknown): v is ThinkingLevel {
  return typeof v === "string" && Object.hasOwn(thinkingLevels, v);
}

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
    providerKind(p.kind) &&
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
    // A newer host may know a reason this build does not. The detail still says it in words.
    identifier(r.reason) &&
    optional(r.status, count) &&
    text(r.detail)
  );
}

/**
 * `hello` passes at any version, because it is how a client finds out which
 * version to speak. Every other command must carry this build's version.
 */
export function isCommand(c: unknown): c is Command {
  if (!record(c)) return false;
  if (c.type === "hello") return Number.isSafeInteger(c.v);
  if (c.v !== PROTOCOL_VERSION) return false;
  switch (c.type) {
    case "session.create":
    case "task.list":
    case "provider.list":
    case "model.default":
    case "storage.usage":
    case "storage.persist":
      return true;
    case "approval.resolve":
      return (
        identifier(c.approvalId) &&
        (c.decision === "allow" || c.decision === "deny") &&
        (c.remember === undefined || c.remember === "session")
      );
    case "tools.provide":
      return (
        identifier(c.providerId) &&
        Array.isArray(c.tools) &&
        c.tools.every(isToolSpec)
      );
    case "tools.result":
      return identifier(c.invocationId) && text(c.text) && flag(c.isError);
    case "session.list":
      return optional(c.limit, positive) && optional(c.cursor, identifier);
    case "attachment.get":
      return identifier(c.sessionId) && identifier(c.attachmentId);
    case "session.get":
    case "session.delete":
      return identifier(c.sessionId);
    case "session.rename":
      return identifier(c.sessionId) && text(c.title);
    case "run.start":
      return (
        identifier(c.sessionId) &&
        identifier(c.requestId) &&
        (identifier(c.input) ||
          (record(c.input) &&
            c.input.kind === "a2ui.action" &&
            record(c.input.message))) &&
        optional(c.model, isModelRef) &&
        optional(c.a2ui, isA2uiCapabilities) &&
        (c.images === undefined ||
          (Array.isArray(c.images) && c.images.every(isImageInput))) &&
        providers(c.toolProviders) &&
        (c.whenBusy === undefined ||
          c.whenBusy === "steer" ||
          c.whenBusy === "follow-up" ||
          c.whenBusy === "reject") &&
        optional(c.thinkingLevel, isThinkingLevel)
      );
    case "run.resume":
      return (
        identifier(c.sessionId) &&
        identifier(c.requestId) &&
        (c.decisions === undefined ||
          (record(c.decisions) &&
            Object.values(c.decisions).every(
              (decision) => decision === "retry" || decision === "fail",
            ))) &&
        optional(c.model, isModelRef) &&
        optional(c.a2ui, isA2uiCapabilities) &&
        providers(c.toolProviders) &&
        optional(c.thinkingLevel, isThinkingLevel)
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
      return (
        identifier(c.id) && identifier(c.name) && optional(c.progress, flag)
      );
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
    isUsage(r.usage)
  );
}

export function isUsage(u: unknown): u is Usage {
  return (
    record(u) &&
    count(u.input) &&
    count(u.output) &&
    count(u.cacheRead) &&
    count(u.cacheWrite) &&
    count(u.totalTokens)
  );
}

const statuses = ["running", "completed", "failed", "cancelled", "interrupted"];

export function isToolSpec(t: unknown): t is ToolSpec {
  return (
    record(t) &&
    identifier(t.name) &&
    /^[A-Za-z0-9_-]{1,64}$/.test(t.name) &&
    text(t.description) &&
    record(t.parameters)
  );
}

const isApproval = (a: unknown): a is Approval =>
  record(a) &&
  identifier(a.id) &&
  identifier(a.toolCallId) &&
  identifier(a.tool) &&
  "args" in a &&
  optional(a.title, text) &&
  optional(a.target, text) &&
  optional(a.description, text) &&
  optional(a.destructive, flag) &&
  optional(a.remember, flag) &&
  optional(a.expiresAt, count);

function isRun(r: unknown): r is Run {
  return (
    record(r) &&
    identifier(r.id) &&
    statuses.includes(r.status as string) &&
    count(r.startedAt) &&
    optional(r.endedAt, count) &&
    optional(r.resumes, identifier) &&
    (r.approvals === undefined ||
      (Array.isArray(r.approvals) && r.approvals.every(isApproval))) &&
    // A newer host may fail a run with a code this build does not know.
    (r.error === undefined ||
      (record(r.error) && identifier(r.error.code) && text(r.error.message))) &&
    (r.tools === undefined ||
      (Array.isArray(r.tools) && r.tools.every(isToolCall))) &&
    optional(r.model, isModelRef) &&
    optional(r.usage, isUsage)
  );
}

const imageTypes: string[] = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
];
/** Base64 as `btoa` and a data URL write it. Its length is the host's to limit. */
const base64 = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(v);
const isImageInput = (i: unknown): i is ImageInput =>
  record(i) &&
  imageTypes.includes(i.mediaType as string) &&
  base64(i.data) &&
  optional(i.name, text);

export function isAttachment(a: unknown): a is Attachment {
  return (
    record(a) &&
    identifier(a.id) &&
    imageTypes.includes(a.mediaType as string) &&
    base64(a.data) &&
    optional(a.name, text)
  );
}

/** The tool providers a run prefers: a few identifiers at most. */
const providers = (v: unknown) =>
  v === undefined ||
  (Array.isArray(v) && v.length <= 16 && v.every(identifier));

function isPart(p: unknown): p is Part {
  if (!record(p)) return false;
  switch (p.type) {
    case "text":
    case "thinking":
      return text(p.text);
    case "tool-call":
      return (
        identifier(p.id) &&
        identifier(p.name) &&
        optional(p.label, text) &&
        "args" in p &&
        toolStatuses.includes(p.status as string)
      );
    case "tool-result":
      return (
        identifier(p.toolCallId) &&
        text(p.name) &&
        text(p.text) &&
        flag(p.isError)
      );
    case "a2ui":
      return Array.isArray(p.messages) && p.messages.every(record);
    case "compaction":
      return text(p.summary) && count(p.tokens);
    case "image":
      return (
        identifier(p.attachmentId) &&
        imageTypes.includes(p.mediaType as string) &&
        optional(p.name, text)
      );
    default:
      // A kind of part this build does not know. A newer host may send one:
      // the rest of the message is still good, and a client draws what it knows.
      return identifier(p.type);
  }
}

export function isMessage(m: unknown): m is Message {
  return (
    record(m) &&
    identifier(m.id) &&
    (m.role === "user" || m.role === "assistant" || m.role === "tool") &&
    Array.isArray(m.parts) &&
    m.parts.every(isPart) &&
    count(m.createdAt) &&
    optional(m.runId, identifier) &&
    optional(m.model, isModelRef) &&
    optional(m.usage, isUsage)
  );
}

function isSessionState(s: unknown): s is Record<string, unknown> {
  return (
    record(s) &&
    identifier(s.id) &&
    text(s.title) &&
    count(s.createdAt) &&
    count(s.updatedAt) &&
    count(s.sequence) &&
    Number.isSafeInteger(s.sequence) &&
    (s.run === null || isRun(s.run)) &&
    optional(s.model, isModelRef)
  );
}

export function isSessionSummary(s: unknown): s is SessionSummary {
  return isSessionState(s) && count(s.messageCount);
}

export function isSession(s: unknown): s is Session {
  return (
    isSessionState(s) &&
    Array.isArray(s.messages) &&
    s.messages.every(isMessage)
  );
}

export function isSessionPage(p: unknown): p is SessionPage {
  return (
    record(p) &&
    Array.isArray(p.sessions) &&
    p.sessions.every(isSessionSummary) &&
    optional(p.nextCursor, identifier)
  );
}

export function isSessionEvent(e: unknown): e is SessionEvent {
  if (
    !record(e) ||
    !identifier(e.sessionId) ||
    !Number.isSafeInteger(e.sequence)
  )
    return false;
  switch (e.kind) {
    case "snapshot":
      return (
        isSession(e.snapshot) &&
        e.snapshot.id === e.sessionId &&
        e.snapshot.sequence === e.sequence
      );
    case "message.added":
    case "message.updated":
      return isMessage(e.message);
    case "message.delta":
      return (
        identifier(e.messageId) &&
        count(e.part) &&
        (e.type === "text" || e.type === "thinking") &&
        text(e.text)
      );
    case "run.updated":
      return isRun(e.run);
    case "session.updated":
      return (
        text(e.title) && count(e.updatedAt) && optional(e.model, isModelRef)
      );
    case "session.deleted":
      return true;
    default:
      return false;
  }
}

function isTaskEvent(e: unknown): e is TaskEvent {
  if (!record(e) || !identifier(e.taskId)) return false;
  if (e.kind === "task.delta") return text(e.text);
  return e.kind === "task.tool" && isToolCall(e.tool);
}

export function isHarnessEvent(e: unknown): e is HarnessEvent {
  return (
    isSessionEvent(e) ||
    isTaskEvent(e) ||
    (record(e) &&
      (e.kind === "providers.changed" ||
        ((e.kind === "tool.invoke" || e.kind === "tool.cancel") &&
          identifier(e.providerId) &&
          identifier(e.invocationId) &&
          (e.kind === "tool.cancel" || (identifier(e.tool) && "args" in e)))))
  );
}

export function isHostInfo(h: unknown): h is HostInfo {
  return (
    record(h) &&
    Array.isArray(h.protocol) &&
    h.protocol.every((v) => Number.isSafeInteger(v)) &&
    strings(h.capabilities) &&
    optional(h.a2ui, isA2uiInfo) &&
    optional(h.providerKinds, providerKinds)
  );
}

export function isStorageUsage(u: unknown): u is StorageUsage {
  return (
    record(u) &&
    optional(u.usage, count) &&
    optional(u.quota, count) &&
    flag(u.persisted)
  );
}
