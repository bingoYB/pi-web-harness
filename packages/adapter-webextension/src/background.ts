import { createClient, type HarnessClient } from "@pi-web/client";
import { createIndexedDBStore } from "@pi-web/persistence";
import {
  type Command,
  HarnessError,
  isCommand,
  PROTOCOL_VERSION,
} from "@pi-web/protocol";
import { createRuntimeHost, type RuntimeOptions } from "@pi-web/runtime-host";
import {
  CONTENT_PORT,
  endpointPattern,
  extensionApi,
  INVITE,
  PORT_NAME,
  record,
  TOOLS_PORT,
} from "./wire.js";

/**
 * What a content-script client may not do unless the extension says
 * otherwise: change a provider, its key or the default model. A page that
 * took over its renderer could otherwise point a provider that has the
 * user's key at an address of its own.
 */
export const CONTENT_CLIENT_REFUSED: readonly Command["type"][] = [
  "provider.put",
  "provider.delete",
  "credential.set",
  "credential.clear",
  "model.setDefault",
];

export type ExtensionHostOptions = RuntimeOptions & {
  /** The IndexedDB database of sessions, providers and keys. Default `"pi-web-harness"`. */
  databaseName?: string;
  /**
   * Whether the background may call a URL, which a provider registry's
   * connection test asks. Default {@link hasEndpointPermission}: model
   * requests leave from the background, so the extension's host permissions
   * decide.
   */
  canReach?: (url: string) => boolean | Promise<boolean>;
  /**
   * Let the content script of the tab in front provide tools. Off by default.
   * A content script is the least trusted part of an extension: its port
   * carries tool provision and nothing else, and the host asks the user before
   * it runs one of its tools unless `toolPolicy` says otherwise.
   *
   * With `inject`, a tab that does not have the content script yet gets that
   * file when a run starts, if the extension may access the tab. That needs
   * the `scripting` permission, and works with `activeTab` alone, so the
   * extension does not have to ask for every site in its manifest.
   */
  contentTools?: boolean | { inject: string };
  /**
   * Let a content script connect as a client, with `connectContentClient`,
   * to show interface such as the chat inside a web page. Off by default:
   * the extension's own pages are then the only clients.
   *
   * A content script runs in the page's process, next to code the extension
   * does not control. A page cannot reach a content script's variables, but
   * a page that compromises its renderer can send what the content script
   * could send. With this on, that is everything a client may do: read every
   * session, start runs, answer the questions a run asks. Read the threat
   * model before turning it on. An extension page in a frame is the more
   * isolated way to put the chat into a page.
   *
   * `refuse` lists the commands a content-script client may not send.
   * Default {@link CONTENT_CLIENT_REFUSED}: providers, keys and the default
   * model stay with the extension's own pages. `refuse: []` allows them.
   */
  contentClients?: boolean | { refuse?: readonly Command["type"][] };
  /**
   * Keep the background awake while a run or a task is in progress, and only
   * then. Chrome stops a service worker that has seen no extension event for
   * 30 seconds, and Firefox suspends an event page that has been idle as long,
   * even with a port open or a response still streaming. A model that streams
   * for longer than that with no page connected is cut off. Default true.
   */
  keepAlive?: boolean;
};

/** The host in an extension's background. */
export interface ExtensionHost {
  /** The same SDK that pages use, bound to this host, for work the background starts itself. */
  client: HarnessClient;
  /** Stop listening for connections, close every port and stop the host. */
  dispose(): Promise<void>;
}

/** How often the background makes a call to the extension API while it has work, in milliseconds. */
const KEEP_ALIVE = 20_000;

/** How long the content script of a tab may take to offer its tools when a run starts. */
const INVITE_TIMEOUT = 1000;

/**
 * Whether the extension may call an endpoint. `startExtensionHost` hands it
 * to its provider registry as `canReach`, so that a failed connection test
 * can name a missing permission.
 */
export function hasEndpointPermission(url: string): Promise<boolean> {
  return extensionApi().permissions.contains({
    origins: [endpointPattern(url)],
  });
}

/**
 * The host, in the extension's background: Chrome's service worker, or
 * Firefox's event page in Manifest V2 or V3. Call it synchronously at the
 * top level of the background script, so the browser can wake it.
 */
export function startExtensionHost(
  options: ExtensionHostOptions,
): ExtensionHost {
  const {
    databaseName,
    contentTools = false,
    contentClients = false,
    keepAlive = true,
    ...hostOptions
  } = options;
  /** The commands a content-script client is refused, when it is admitted at all. */
  const refused = new Set<string>(
    typeof contentClients === "object"
      ? (contentClients.refuse ?? CONTENT_CLIENT_REFUSED)
      : CONTENT_CLIENT_REFUSED,
  );
  let awake: ReturnType<typeof setInterval> | undefined;
  const inject =
    typeof contentTools === "object" ? contentTools.inject : undefined;
  const host = createRuntimeHost({
    ...hostOptions,
    store: options.store ?? createIndexedDBStore(databaseName),
    canReach: hostOptions.canReach ?? hasEndpointPermission,
    onBusy(busy) {
      hostOptions.onBusy?.(busy);
      if (!keepAlive) return;
      clearInterval(awake);
      awake = undefined;
      // Any call to an extension API counts as activity. This one does nothing else.
      if (busy)
        awake = setInterval(
          () =>
            void extensionApi()
              .runtime.getPlatformInfo()
              .catch(() => undefined),
          KEEP_ALIVE,
        );
    },
  });
  const ports = new Set<chrome.runtime.Port>();
  /** Sessions with a run in progress, as the host reports them. */
  const running = new Set<string>();
  const unwatch = host.subscribe((event) => {
    if (!("kind" in event) || event.kind !== "run.updated") return;
    if (event.run.status === "running") running.add(event.sessionId);
    else running.delete(event.sessionId);
  });
  const api = extensionApi();
  const extensionRoot = api.runtime.getURL("");
  /** Which connection provides the tools of a provider. An invocation goes to that one only. */
  const owners = new Map<string, chrome.runtime.Port>();
  /** Content-script connections, with the tab each is in and how to close it. */
  const content = new Map<
    chrome.runtime.Port,
    { tabId?: number; close(): void }
  >();

  /**
   * Ask the content script of the tab in front to offer its tools, and wait a
   * bounded time for it. The tools of other tabs are withdrawn first: a tool
   * that reads the page reads the page the user is looking at.
   */
  async function invite() {
    const { tabs, scripting } = extensionApi();
    try {
      const [tab] = await tabs.query({
        active: true,
        lastFocusedWindow: true,
      });
      for (const [port, { tabId, close }] of [...content])
        if (tabId !== tab?.id) {
          close();
          port.disconnect();
        }
      const tabId = tab?.id;
      if (tabId === undefined) return;
      const ask = () =>
        Promise.race([
          tabs.sendMessage(tabId, { type: INVITE }, { frameId: 0 }),
          new Promise((resolve) => setTimeout(resolve, INVITE_TIMEOUT)),
        ]);
      try {
        await ask();
      } catch (missing) {
        // Nothing in the tab listens. Put the script there if the extension may.
        if (!inject) throw missing;
        await scripting.executeScript({
          target: { tabId },
          files: [inject],
        });
        await ask();
      }
    } catch {
      // A tab without the content script, or one the extension may not access, has nothing to offer.
    }
  }

  function attach(port: chrome.runtime.Port) {
    const sender = port.sender;
    // A content script may open the tools port, and the content client port
    // when the extension allows it. The page port is for extension pages.
    const restricted = port.name === TOOLS_PORT;
    const inPage = port.name === CONTENT_PORT;
    if (!restricted && !inPage && port.name !== PORT_NAME) return;
    const admitted =
      sender?.id === api.runtime.id &&
      (restricted
        ? Boolean(contentTools)
        : inPage
          ? Boolean(contentClients)
          : Boolean(sender.url?.startsWith(extensionRoot)));
    if (!admitted) {
      port.disconnect();
      return;
    }

    ports.add(port);
    const post = (message: unknown) => {
      if (!ports.has(port)) return;
      try {
        port.postMessage(message);
      } catch {
        // A panel may close between a persisted write and its notification.
        detach();
      }
    };
    // Task invocations this page is still waiting for.
    const tasks = new Set<string>();
    const unsubscribe = host.subscribe((event) => {
      // A tool invocation goes to the connection that provides the tool.
      if ("providerId" in event) {
        if (owners.get(event.providerId) === port)
          post({ type: "event", event });
        return;
      }
      // A content script learns nothing about sessions or settings.
      if (restricted) return;
      // A task's progress goes to the page that started it.
      if ("taskId" in event && !tasks.has(event.taskId)) return;
      post({ type: "event", event });
    });
    if (restricted)
      content.set(port, { tabId: sender?.tab?.id, close: detach });

    function detach() {
      if (!ports.delete(port)) return;
      content.delete(port);
      // What this connection provided is gone with it.
      for (const [providerId, owner] of [...owners])
        if (owner === port) {
          owners.delete(providerId);
          void host
            .request({
              v: PROTOCOL_VERSION,
              type: "tools.provide",
              providerId,
              tools: [],
            })
            .catch(() => undefined);
        }
      unsubscribe();
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener(detach);
      // A task result has nowhere to go once its page is gone, so stop paying for it.
      for (const id of tasks)
        void host
          .request({ v: PROTOCOL_VERSION, type: "task.cancel", id })
          .catch(() => undefined);
      tasks.clear();
    }

    async function onMessage(message: unknown) {
      if (
        !record(message) ||
        message.type !== "request" ||
        typeof message.id !== "string"
      )
        return;
      const { id } = message;
      // The host checks the command, and tells a page from another release so.
      const command = message.command as Command;
      const task =
        isCommand(command) && command.type === "task.run"
          ? command.id
          : undefined;
      if (task) tasks.add(task);
      try {
        const provides =
          isCommand(command) && command.type === "tools.provide"
            ? command
            : undefined;
        if (
          restricted &&
          !provides &&
          !(isCommand(command) && command.type === "tools.result")
        )
          throw new HarnessError(
            "FORBIDDEN",
            "A content script may provide tools and nothing else",
          );
        if (inPage && record(command) && refused.has(String(command.type)))
          throw new HarnessError(
            "FORBIDDEN",
            `This extension does not let a content script send ${String(command.type)}`,
          );
        if (provides) {
          const owner = owners.get(provides.providerId);
          if (owner && owner !== port)
            throw new HarnessError(
              "FORBIDDEN",
              "Another connection provides these tools",
            );
        }
        // The page in front may have tools to offer for a run that begins.
        // Input for a session that is running joins that run, which keeps
        // the tools it started with: inviting now would withdraw them and
        // offer tools the run cannot use.
        if (
          contentTools &&
          isCommand(command) &&
          (command.type === "run.start" || command.type === "run.resume") &&
          !running.has(command.sessionId)
        )
          await invite();
        const value = await host.request(command);
        if (provides && ports.has(port)) {
          if (provides.tools.length) owners.set(provides.providerId, port);
          else owners.delete(provides.providerId);
        }
        post({ type: "result", id, value });
      } catch (error) {
        post({
          type: "failure",
          id,
          code:
            record(error) && typeof error.code === "string"
              ? error.code
              : "HOST_ERROR",
          message:
            error instanceof Error ? error.message : "Host request failed",
        });
      } finally {
        if (task) tasks.delete(task);
      }
    }
    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(detach);
  }

  api.runtime.onConnect.addListener(attach);
  return {
    client: createClient(host),
    async dispose() {
      api.runtime.onConnect.removeListener(attach);
      unwatch();
      clearInterval(awake);
      for (const port of ports) port.disconnect();
      ports.clear();
      owners.clear();
      content.clear();
      await host.dispose();
    },
  };
}
