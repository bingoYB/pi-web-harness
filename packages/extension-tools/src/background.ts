import type { HostTool } from "@pi-web-harness/runtime-host";

/**
 * Tools for an extension's background. Give them to the host as `tools`.
 * Each says which manifest permissions it needs, in `permissions`. A tool
 * whose permission is missing fails with the browser's own message, which
 * the model reads. They work in Chrome and in Firefox, in Manifest V2 and V3.
 */
export type ExtensionTool = HostTool & {
  /** What the manifest must grant for the tool to work. */
  permissions: readonly string[];
};

/**
 * The extension API: Firefox's `browser`, whose methods return promises in
 * Manifest V2 as well, or else `chrome`.
 */
const api = (): typeof chrome =>
  (globalThis as { browser?: typeof chrome }).browser ?? chrome;

const text = (value: string) => ({
  content: [{ type: "text" as const, text: value }],
  details: null,
});
const field = (args: unknown, name: string) =>
  typeof args === "object" && args !== null
    ? (args as Record<string, unknown>)[name]
    : undefined;

/**
 * A picture of the visible part of the tab in front. Needs `activeTab`, which
 * Chrome grants for a tab when the user invokes the extension on it, or the
 * `<all_urls>` host permission. The model must accept images. Asks first.
 */
export function captureVisibleTab(
  options: { quality?: number } = {},
): ExtensionTool {
  return {
    name: "capture_visible_tab",
    label: "Capture the visible tab",
    description:
      "Take a picture of the visible part of the browser tab the user is looking at.",
    parameters: { type: "object", properties: {} },
    policy: "ask",
    permissions: ["activeTab"],
    async execute() {
      const url = await api().tabs.captureVisibleTab({
        format: "jpeg",
        quality: options.quality ?? 60,
      });
      const [, mimeType, data] = /^data:([^;]+);base64,(.*)$/.exec(url) ?? [];
      if (!data) throw new Error("The browser returned no picture.");
      return {
        content: [
          { type: "text", text: "A picture of the visible part of the tab." },
          { type: "image", data, mimeType },
        ],
        details: null,
      };
    },
  };
}

/**
 * The open tabs, one per line. Needs `tabs` to see titles and addresses:
 * without it Chrome gives them only for sites the extension may access. The
 * list tells the model what the user has open, so it asks first.
 */
export function listTabs(): ExtensionTool {
  return {
    name: "list_tabs",
    label: "List tabs",
    description:
      "List the open browser tabs with their ids, titles and addresses. The tab the user is looking at is marked.",
    parameters: { type: "object", properties: {} },
    policy: "ask",
    permissions: ["tabs"],
    async execute() {
      const tabs = await api().tabs.query({});
      if (!tabs.length) return text("No tabs are open.");
      return text(
        tabs
          .map((tab) =>
            [
              `id ${tab.id}`,
              tab.active ? "in front" : "",
              tab.title ?? "(no title)",
              tab.url ?? "(address not available)",
            ]
              .filter(Boolean)
              .join(" | "),
          )
          .join("\n"),
      );
    },
  };
}

/** Bring a tab to the front. Needs no permission. It changes what the user sees, so it asks first. */
export function activateTab(): ExtensionTool {
  return {
    name: "activate_tab",
    label: "Switch tab",
    description: "Bring a browser tab to the front, by its id from list_tabs.",
    parameters: {
      type: "object",
      properties: {
        tabId: { type: "integer", description: "The id of the tab." },
      },
      required: ["tabId"],
    },
    policy: "ask",
    permissions: [],
    async execute(_callId, args) {
      const tabId = field(args, "tabId");
      if (typeof tabId !== "number" || !Number.isSafeInteger(tabId))
        throw new Error("tabId must be the id of a tab.");
      const tab = await api().tabs.update(tabId, { active: true });
      if (tab?.windowId !== undefined)
        await api().windows?.update(tab.windowId, { focused: true });
      return text(`Tab ${tabId} is in front: ${tab?.title ?? ""}`.trim());
    },
  };
}
