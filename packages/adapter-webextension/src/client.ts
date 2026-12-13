import { connect } from "./connection.js";
import { endpointPattern, PORT_NAME } from "./wire.js";

/**
 * Ask the user to let the extension call one model endpoint. Chrome only
 * allows this from a user gesture in an extension page, so call it from the
 * click that saves the provider. The manifest must list the endpoint's scheme
 * under `optional_host_permissions`. Resolves to whether access was granted.
 */
export function requestEndpointPermission(baseUrl: string): Promise<boolean> {
  return chrome.permissions.request({ origins: [endpointPattern(baseUrl)] });
}

/**
 * A client of the background host for an extension page: the side panel, a
 * popup, the options page. It reconnects by itself when the background
 * restarts, and loads the sessions it follows again.
 */
export function connectExtensionClient() {
  return connect(PORT_NAME);
}
