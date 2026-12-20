import { connectSharedWorker } from "@pi-web-harness/adapter-web/shared-worker-client";
import { Chat } from "@pi-web-harness/ui-react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

const target = document.querySelector("#assistant");
const article = document.querySelector("#document");
if (!target || !article) throw new Error("Missing page elements");

/**
 * The page holds only a client. Where the browser has no SharedWorker, the
 * page runs the host itself, as the other example pages do, and loads that
 * code only then.
 */
async function connect() {
  if ("SharedWorker" in globalThis)
    return connectSharedWorker(
      new SharedWorker(new URL("./agent-worker.ts", import.meta.url), {
        type: "module",
        name: "pi-web-agent",
      }),
    );
  const [{ createWebHarness }, { hostOptions }] = await Promise.all([
    import("@pi-web-harness/adapter-web"),
    import("./shared-options"),
  ]);
  return createWebHarness(hostOptions()).client;
}
const client = await connect();

// The worker has no page, so the tool that reads this one is provided from here.
client.tools.provide([
  {
    name: "read_document",
    description: "Read the document on the page the user is looking at.",
    parameters: { type: "object", properties: {} },
    execute: () => article.textContent ?? "",
  },
]);

createRoot(target).render(
  <StrictMode>
    <Chat client={client} locale="zh-CN" />
  </StrictMode>,
);
