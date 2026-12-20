export const PORT_NAME = "@pi-web-harness/harness/v1";
/** The port of a content script. It carries tool provision and nothing else. */
export const TOOLS_PORT = "@pi-web-harness/harness/tools/v1";
/**
 * The port of a content script that is a client of its own, to show
 * interface in a page. The background accepts it only when the extension
 * turned `contentClients` on.
 */
export const CONTENT_PORT = "@pi-web-harness/harness/content/v1";
/** The message that asks the content script of a tab to offer its tools. */
export const INVITE = "@pi-web-harness/harness/tools/invite";

/**
 * The extension API of the browser this runs in. Firefox has `browser`, whose
 * methods return promises in Manifest V2 and V3, and an alias `chrome`, whose
 * methods return them in Manifest V3 only. Chrome has `chrome`. Looked up at
 * each use, so that a test can replace either.
 */
export function extensionApi(): typeof chrome {
  return (globalThis as { browser?: typeof chrome }).browser ?? chrome;
}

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
