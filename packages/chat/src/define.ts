import type { HarnessClient } from "@pi-web-harness/client";
import { type ChatHandle, type MountOptions, mountChat } from "./mount.js";

/** What `<pi-web-chat>` takes as a property, because an attribute can only hold text. */
export type ChatElementOptions = Omit<
  MountOptions,
  | "client"
  | "layout"
  | "locale"
  | "theme"
  | "defaultOpen"
  | "onOpenChange"
  | "onStateChange"
>;

/**
 * The `<pi-web-chat>` element. Attributes: `layout` (`inline` or `floating`),
 * `locale`, `theme` and `open`. The client is a property, and the chat appears
 * once it is set. The element fires `pi-open-change` when a floating chat
 * opens or closes, and `pi-state-change` with the chat's `ChatState` when it
 * mounts and whenever the state changes.
 */
export interface ChatElement extends HTMLElement {
  /** The harness client to talk to. Nothing is shown until this is set. */
  client: HarnessClient | null;
  /** Everything else `mountChat` accepts: features, labels, renderers, slots, suggestions and so on. */
  options: ChatElementOptions;
  open(): void;
  close(): void;
  send(text: string): Promise<boolean>;
  newSession(): void;
  select(sessionId: string): void;
}

declare global {
  interface HTMLElementTagNameMap {
    "pi-web-chat": ChatElement;
  }
}

const one = <T extends string>(value: string | null, allowed: readonly T[]) =>
  allowed.find((item) => item === value);

/**
 * Register the chat as a custom element. Does nothing where custom elements
 * do not exist, such as on a server, and nothing when the name is taken.
 */
export function defineChatElement(tag = "pi-web-chat") {
  if (typeof customElements === "undefined" || customElements.get(tag)) return;
  class PiWebChat extends HTMLElement implements ChatElement {
    static observedAttributes = ["layout", "locale", "theme"];
    #client: HarnessClient | null = null;
    #options: ChatElementOptions = {};
    #handle: ChatHandle | undefined;

    get client() {
      return this.#client;
    }
    set client(client: HarnessClient | null) {
      if (client === this.#client) return;
      this.#client = client;
      // Another client is another chat. Nothing of the old one applies.
      this.#unmount();
      this.#sync();
    }
    get options() {
      return this.#options;
    }
    set options(options: ChatElementOptions) {
      this.#options = options ?? {};
      this.#sync();
    }

    connectedCallback() {
      this.#sync();
    }
    disconnectedCallback() {
      this.#unmount();
    }
    attributeChangedCallback() {
      this.#sync();
    }

    #read(): MountOptions | undefined {
      if (!this.#client) return undefined;
      const locale = this.getAttribute("locale");
      return {
        ...this.#options,
        client: this.#client,
        layout: one(this.getAttribute("layout"), ["inline", "floating"]),
        locale: one(locale, ["en", "zh-CN", "auto"]),
        theme: one(this.getAttribute("theme"), ["light", "dark", "auto"]),
        defaultOpen: this.hasAttribute("open"),
        onOpenChange: (open) => {
          this.toggleAttribute("open", open);
          this.dispatchEvent(
            new CustomEvent("pi-open-change", { detail: { open } }),
          );
        },
        onStateChange: (state) => {
          this.dispatchEvent(
            new CustomEvent("pi-state-change", { detail: state }),
          );
        },
      };
    }
    #sync() {
      if (!this.isConnected) return;
      const options = this.#read();
      if (!options) return;
      if (this.#handle) this.#handle.update(options);
      else this.#handle = mountChat(this, options);
    }
    #unmount() {
      this.#handle?.unmount();
      this.#handle = undefined;
    }
    #chat() {
      if (!this.#handle)
        throw new Error(
          `<${tag}> has no client yet, or is not in the document.`,
        );
      return this.#handle;
    }

    open() {
      this.#chat().open();
    }
    close() {
      this.#chat().close();
    }
    send(text: string) {
      return this.#chat().send(text);
    }
    newSession() {
      this.#chat().newSession();
    }
    select(sessionId: string) {
      this.#chat().select(sessionId);
    }
  }
  customElements.define(tag, PiWebChat);
}
