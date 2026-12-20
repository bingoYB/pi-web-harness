// Importing this entry registers the `<pi-web-chat>` element.
import "@pi-web-harness/chat/element";
import { documentTool, startHarness } from "./harness";

const field = document.querySelector<HTMLTextAreaElement>("#document");
const chat = document.querySelector("pi-web-chat");
if (!field || !chat) throw new Error("Missing page elements");

const { client } = await startHarness({
  tools: [documentTool(() => field.value)],
});
// Attributes hold the text options. What an attribute cannot hold is a
// property: `options` for lists and functions, and the client, an object.
chat.options = { suggestions: [{ label: "读取当前文档" }] };
chat.client = client;
