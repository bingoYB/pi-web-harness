// The renderer for generated interface, built against the React this package
// carries. A page that mounts the chat with `mountChat` or the element takes
// it from here, so that both use one React:
//
//   import { createA2uiRenderer } from "@pi-web-harness/chat/a2ui";
//   mountChat(element, { client, a2ui: createA2uiRenderer() });
//
// It is a chunk of its own. A page that does not import it does not load it.
export {
  type A2uiRendererOptions,
  createA2uiRenderer,
} from "@pi-web-harness/a2ui/react";
