import type { ClientTool } from "@pi-web-harness/client";

/**
 * Tools for a content script: they read the page the script runs in. Give
 * them to `provideContentTools`. They need no permission beyond the content
 * script's own match pattern.
 *
 * What they return is page content, and a page can be written to mislead a
 * model. They only read, and the host asks the user before it runs one.
 */

const number = (value: unknown, fallback: number, max: number) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(Math.max(Math.trunc(value), 1), max)
    : fallback;
const field = (args: unknown, name: string) =>
  typeof args === "object" && args !== null
    ? (args as Record<string, unknown>)[name]
    : undefined;

export interface ReadPageTextOptions {
  /** Characters returned when the model does not say, and the most it may ask for. Default 20 000. */
  maxChars?: number;
}

/** The title, address and visible text of the page. */
export function readPageText(options: ReadPageTextOptions = {}): ClientTool {
  const most = options.maxChars ?? 20_000;
  return {
    name: "read_page_text",
    description:
      "Read the title, address and visible text of the web page the user is looking at.",
    parameters: {
      type: "object",
      properties: {
        maxChars: {
          type: "integer",
          minimum: 1,
          maximum: most,
          description: `How many characters of text to return. Default ${most}.`,
        },
      },
    },
    execute(args) {
      const limit = number(field(args, "maxChars"), most, most);
      // biome-ignore lint/performance/useDomNodeTextContent: `innerText` leaves out what the page hides, which `textContent` would include
      const text = (document.body?.innerText ?? "")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      const cut = text.length > limit;
      return [
        `Title: ${document.title}`,
        `Address: ${location.href}`,
        "",
        cut ? text.slice(0, limit) : text || "(The page shows no text.)",
        ...(cut
          ? [`\n[The first ${limit} of ${text.length} characters are shown.]`]
          : []),
      ].join("\n");
    },
  };
}

/** The text the user has selected on the page. */
export function readSelection(): ClientTool {
  return {
    name: "read_selection",
    description: "Read the text the user has selected on the web page.",
    parameters: { type: "object", properties: {} },
    execute() {
      const text = getSelection()?.toString().trim();
      return text || "Nothing is selected on the page.";
    },
  };
}
