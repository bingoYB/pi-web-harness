export const PORT_NAME = "@pi-web/harness/v1";
/** The port of a content script. It carries tool provision and nothing else. */
export const TOOLS_PORT = "@pi-web/harness/tools/v1";
/** The message that asks the content script of a tab to offer its tools. */
export const INVITE = "@pi-web/harness/tools/invite";

/**
 * The host permission that covers an endpoint: its scheme and host, on any
 * port and path. Chrome grants host access per host, so this is the narrowest
 * pattern that lets the service worker call the endpoint.
 */
export function endpointPattern(url: string) {
  const { protocol, hostname } = new URL(url);
  return `${protocol}//${hostname}/*`;
}

export function record(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null;
}
