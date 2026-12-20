import { createA2uiFormat } from "@pi-web-harness/a2ui/host";
import { createA2uiRenderer } from "@pi-web-harness/a2ui/react";
import { Chat } from "@pi-web-harness/ui-react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { a2uiDemoReply } from "../../shared/a2ui-demo";
import { documentTool, startHarness } from "./harness";

// Generated interface is opt-in at both ends. This page is the only one that
// imports `@pi-web-harness/a2ui`, so the other pages do not carry its code.
const query = new URLSearchParams(location.search);
// `?media=1` lets the model use images, video and audio, from this origin only.
const media = query.get("media") === "1";
// `?renderer=off` leaves the chat without a renderer: the host then answers in text.
const drawing = query.get("renderer") !== "off";

const target = document.querySelector("#assistant");
if (!target) throw new Error("Missing page elements");

const { client } = await startHarness({
  tools: [documentTool(() => "")],
  database: "a2ui",
  responseFormats: [createA2uiFormat(media ? { components: "all" } : {})],
  // Without the renderer the host is not asked for interface, so the demo model writes none.
  demoReply: drawing ? a2uiDemoReply : undefined,
});
const a2ui = drawing
  ? createA2uiRenderer({
      media: { allowedOrigins: media ? [location.origin] : [] },
    })
  : undefined;

createRoot(target).render(
  <StrictMode>
    <Chat client={client} locale="zh-CN" a2ui={a2ui} />
  </StrictMode>,
);
