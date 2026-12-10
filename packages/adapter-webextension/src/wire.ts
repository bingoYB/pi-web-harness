export const PORT_NAME = "@pi-web/harness/v1";

export function record(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null;
}
