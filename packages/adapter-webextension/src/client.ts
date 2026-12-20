import type { HarnessClient } from "@pi-web-harness/client";
import { connect } from "./connection.js";
import { endpointPattern, extensionApi, PORT_NAME } from "./wire.js";

/**
 * Ask the user to let the extension call one model endpoint. Browsers allow
 * this only from a user gesture in an extension page, and Firefox only before
 * the handler awaits anything, so make it the first thing the click that
 * saves the provider does. The manifest must list the endpoint's scheme under
 * `optional_host_permissions`, or in Manifest V2 under `optional_permissions`.
 * Resolves to whether access was granted.
 */
export function requestEndpointPermission(baseUrl: string): Promise<boolean> {
  return extensionApi().permissions.request({
    origins: [endpointPattern(baseUrl)],
  });
}

/**
 * A client of the background host for an extension page: the side panel, a
 * popup, the options page. It reconnects by itself when the background
 * restarts, and loads the sessions it follows again. `disconnect()` closes
 * it for good.
 */
export function connectExtensionClient(): HarnessClient & {
  disconnect(): void;
} {
  return connect(PORT_NAME);
}
