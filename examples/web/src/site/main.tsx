import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { startHarness } from "../harness";
import { App } from "./app";
import {
  describeCall,
  provideSiteTools,
  systemPrompt,
  toolPolicy,
} from "./assistant";
import { createSiteDemoModel } from "./demo-model";
import { getLang } from "./i18n";
import { applyTheme, theme } from "./prefs";
import "./site.css";

// The tool site. The tools work on their own; the assistant joins once the
// harness has started, and the site goes on without it if it cannot.
applyTheme(theme.get());
const container = document.getElementById("root");
if (!container) throw new Error("Missing #root element");
const root = createRoot(container);
const render = (
  client: Parameters<typeof App>[0]["client"],
  failure?: string,
) =>
  root.render(
    <StrictMode>
      <App client={client} failure={failure} />
    </StrictMode>,
  );
render(null);

try {
  const { client } = await startHarness({
    database: "toolbox",
    demoModel: createSiteDemoModel(getLang),
    systemPrompt,
    toolPolicy,
    // The question before a change says what it does, in the language on screen.
    approvalPrompt: describeCall,
  });
  // The tools act on this page, so the page lends them to the host.
  provideSiteTools(client);
  render(client);
} catch (error) {
  render(null, error instanceof Error ? error.message : String(error));
}
