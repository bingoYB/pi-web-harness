/** The name of the lock a page holds while it lives starts with this. */
export const LOCK_PREFIX = "pi-web/page/";

/** What this needs of a `MessagePort`. */
export interface PortLike {
  postMessage(message: unknown): void;
  // biome-ignore lint/suspicious/noExplicitAny: a real port hands its listener a MessageEvent
  onmessage: ((event: any) => any) | null;
  start?(): void;
  close(): void;
}

export function record(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null;
}
