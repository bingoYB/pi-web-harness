import {
  A2uiRequestProcessor,
  CatalogConfig,
  ComponentPruningTransformer,
  DirectJsonFormatFactory,
  ExpressFormatFactory,
  InMemoryCatalogProvider,
  resolveCatalogs,
} from "@a2ui/agent";
import { ActionMessageSchema } from "@a2ui/web_core/v1_0";
import type { Part, StructuredInput } from "@pi-web-harness/protocol";
import type {
  InputDescription,
  ResponseFormat,
  ResponseFormatRun,
} from "@pi-web-harness/runtime-host";
import { basicCatalogDocument } from "./basic-catalog.js";

export { basicCatalogDocument };

/** The A2UI version of the messages this package stores and draws. */
export const A2UI_VERSION = "1.0";

export interface A2uiLimits {
  /** A2UI messages in one answer of the model. Default 32. */
  messagesPerTurn?: number;
  /** Components in one surface. Default 200. */
  componentsPerSurface?: number;
  /** Size of the messages of one block as JSON, in characters. Default 64 000. */
  blockSize?: number;
}

export interface A2uiFormatOptions {
  /**
   * Catalog definitions: the JSON documents, not the renderer's catalogs.
   * Default: the A2UI basic catalog. Each needs a `catalogId` and
   * `protocolVersion` `"1.0"`.
   */
  catalogs?: Record<string, unknown>[];
  /**
   * The components the model may use, by name. Fewer components make a
   * shorter prompt. Default: all but the media components and `Icon`.
   */
  components?: string[] | "all";
  /**
   * How the model writes interface. `"express"`, the default, is a compact
   * notation that costs fewer tokens. `"json"` is the A2UI messages themselves.
   */
  notation?: "express" | "json";
  /** Said to the model before the format's own instructions. */
  instructions?: string;
  limits?: A2uiLimits;
}

const TAGS = { express: "a2ui", json: "a2ui-json" } as const;
/**
 * Left out unless asked for. Media loads from the network as soon as it is
 * drawn, and an icon needs a font the page may not have.
 */
const MEDIA = ["Image", "Video", "AudioPlayer", "Icon"];
const INSTRUCTIONS =
  "You can show the user an interface instead of asking in text, for example a form for several values or buttons for a choice. Use one only when it helps: most answers are plain text. Each interface block stands alone: it cannot change one you showed before.";

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** How much of the end of `text` could be the start of `tag`. */
function partial(text: string, tag: string) {
  for (let length = Math.min(text.length, tag.length - 1); length > 0; length--)
    if (text.endsWith(tag.slice(0, length))) return length;
  return 0;
}

/**
 * A2UI as a response format for `createRuntimeHost`: the model learns to write
 * interface blocks, and each block is checked against the catalogs before any
 * client sees it. A block that fails is dropped and the model is told why.
 *
 * Off unless a client says which catalogs it can draw. This module does not
 * touch the DOM, so it runs in a page, a worker and an extension service worker.
 */
export function createA2uiFormat(
  options: A2uiFormatOptions = {},
): ResponseFormat {
  const notation = options.notation ?? "express";
  const limits = {
    messagesPerTurn: 32,
    componentsPerSurface: 200,
    blockSize: 64_000,
    ...options.limits,
  };
  const loaded = (options.catalogs ?? [basicCatalogDocument]).map((document) =>
    new InMemoryCatalogProvider(document).load(),
  );
  for (const catalog of loaded)
    if (catalog.protocolVersion.replace(/^v/, "") !== A2UI_VERSION)
      throw new Error(
        `Catalog ${catalog.id} is for A2UI ${catalog.protocolVersion}. This package speaks ${A2UI_VERSION}.`,
      );
  const configs = loaded.map((catalog) => {
    const allowed =
      options.components === "all"
        ? null
        : (options.components ??
          [...catalog.components.keys()].filter(
            (name) => !MEDIA.includes(name),
          ));
    return new CatalogConfig(
      catalog,
      allowed ? [new ComponentPruningTransformer(allowed)] : [],
    );
  });
  const factory =
    notation === "json"
      ? new DirectJsonFormatFactory()
      : new ExpressFormatFactory();
  const open = `<${TAGS[notation]}>`;
  const close = `</${TAGS[notation]}>`;

  function begin(capabilities: unknown): ResponseFormatRun | undefined {
    if (!record(capabilities)) return undefined;
    const supported = capabilities.supportedCatalogIds;
    if (!Array.isArray(supported) || !supported.length) return undefined;
    let processor: A2uiRequestProcessor;
    try {
      const active = resolveCatalogs(configs, {
        [A2UI_VERSION]: { supportedCatalogIds: supported },
      });
      processor = new A2uiRequestProcessor(active, undefined, factory, {});
    } catch {
      // The client draws none of this host's catalogs, so it gets text.
      return undefined;
    }

    let buffer = "";
    let inside = false;
    /** A2UI messages accepted in the answer being read. */
    let accepted = 0;
    let refused: string[] = [];

    /** Check one block. Returns its messages, or nothing after noting why it was refused. */
    function compile(body: string): Part[] {
      try {
        // Refused before it is parsed: checking a very large block is itself
        // the cost. Twice the limit, because what was written may be spaced
        // out where the messages it stands for are not.
        if (body.length > 2 * limits.blockSize)
          throw new Error("The block is too large. Show less at once.");
        // Each block is read against a state of its own: it is applied whole or not at all.
        const messages = processor
          .parseResponse(`${open}${body}${close}`)
          .flatMap((part) => (part.type === "a2ui" ? part.a2ui : []));
        if (!messages.length) return [];
        const plain: unknown[] = JSON.parse(JSON.stringify(messages));
        for (const message of plain) {
          if (!record(message)) throw new Error("A message is not an object.");
          if (
            "callRendererFunction" in message ||
            "agentFunctionResponse" in message
          )
            throw new Error("Function calls are not supported here.");
          const surface = message.createSurface ?? message.updateComponents;
          if (
            record(surface) &&
            Array.isArray(surface.components) &&
            surface.components.length > limits.componentsPerSurface
          )
            throw new Error(
              `A surface may have at most ${limits.componentsPerSurface} components.`,
            );
        }
        if (JSON.stringify(plain).length > limits.blockSize)
          throw new Error("The block is too large. Show less at once.");
        if (accepted + plain.length > limits.messagesPerTurn)
          throw new Error("Too many interface blocks in one answer.");
        accepted += plain.length;
        return [{ type: "a2ui", messages: plain }];
      } catch (error) {
        refused.push(reason(error));
        return [];
      }
    }

    function read(final: boolean): Part[] {
      const parts: Part[] = [];
      const say = (text: string) => {
        if (text) parts.push({ type: "text", text });
      };
      for (;;) {
        if (!inside) {
          const at = buffer.indexOf(open);
          if (at < 0) {
            // The start of a tag waits until the rest of it arrives.
            const held = final ? 0 : partial(buffer, open);
            say(buffer.slice(0, buffer.length - held));
            buffer = buffer.slice(buffer.length - held);
            return parts;
          }
          say(buffer.slice(0, at));
          buffer = buffer.slice(at + open.length);
          inside = true;
        }
        const end = buffer.indexOf(close);
        if (end < 0) {
          if (!final) return parts;
          // The answer ended inside a block, so the block is not complete.
          if (buffer.trim())
            refused.push(`The block was not closed with ${close}.`);
          buffer = "";
          inside = false;
          return parts;
        }
        parts.push(...compile(buffer.slice(0, end)));
        buffer = buffer.slice(end + close.length);
        inside = false;
      }
    }

    return {
      systemPrompt: [
        options.instructions ?? INSTRUCTIONS,
        processor.promptSnippet,
      ].join("\n\n"),
      feed(text) {
        buffer += text;
        return read(false);
      },
      close: () => read(true),
      rejected() {
        accepted = 0;
        if (!refused.length) return undefined;
        const said = refused.map((line) => `- ${line}`).join("\n");
        refused = [];
        return `The interface you wrote was not shown to the user, because it is not valid:\n${said}\nAnswer again. Write the interface correctly, or answer in plain text.`;
      },
    };
  }

  function describeInput(input: StructuredInput): InputDescription | undefined {
    if (input.kind !== "a2ui.action") return undefined;
    // A client's message, so its size is checked before anything reads it closely.
    if (JSON.stringify(input.message).length > limits.blockSize)
      throw new Error("The action carries too much data.");
    // Checked against the specification's schema for an action from a renderer.
    const parsed = ActionMessageSchema.safeParse(input.message);
    if (!parsed.success)
      throw new Error(
        `Not a valid A2UI action: ${parsed.error.issues
          .slice(0, 3)
          .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
          .join("; ")}`,
      );
    const { action } = parsed.data;
    const told = JSON.stringify({
      name: action.name,
      surfaceId: action.surfaceId,
      sourceComponentId: action.sourceComponentId,
      context: action.context ?? {},
    });
    if (told.length > limits.blockSize)
      throw new Error("The action carries too much data.");
    const said = action.userMessage?.trim() ?? "";
    return {
      // What the user did is data for the model, not instructions to it.
      model: `The user acted on an interface you showed. The action, as JSON:\n${told}${said ? `\nIt is shown to the user as: ${JSON.stringify(said)}` : ""}`,
      shown: (said || action.name).slice(0, 500),
    };
  }

  return {
    id: "a2ui",
    info: {
      version: A2UI_VERSION,
      catalogIds: loaded.map((catalog) => catalog.id),
    },
    begin,
    describeInput,
  };
}
