// Importing this entry registers the `<pi-web-chat>` element.
import "@pi-web/chat/element";
import { documentTool, startHarness } from "./harness";

const field = document.querySelector<HTMLTextAreaElement>("#document");
const chat = document.querySelector("pi-web-chat");
if (!field || !chat) throw new Error("Missing page elements");

const { client } = await startHarness({
  tools: [documentTool(() => field.value)],
});
// Attributes hold the text options. The client is an object, so it is a property.
chat.client = client;
