import type { HarnessClient } from "@pi-web-harness/client";
import type { ProviderKind, RunInput } from "@pi-web-harness/protocol";
import {
  forwardRef,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Approvals } from "./approvals.js";
import { Composer, type ComposerProps, type DraftImage } from "./composer.js";
import {
  browserLocale,
  createTranslator,
  type Labels,
  type Locale,
  TextContext,
} from "./i18n.js";
import {
  BackIcon,
  ChatIcon,
  CloseIcon,
  GearIcon,
  MenuIcon,
  PlusIcon,
} from "./icons.js";
import { type ChatStyles, Own, StylesContext } from "./own.js";
import type { A2uiRenderer, PartRenderers } from "./renderers.js";
import { ResumeRun } from "./resume.js";
import { SessionList } from "./session-list.js";
import { chatRoot } from "./shadow.js";
import type {
  ChatSlots,
  ChatState,
  ChatSuggestion,
  SlotProps,
} from "./slots.js";
import { type ChatTokens, tokenStyle } from "./tokens.js";
import { Transcript } from "./transcript.js";
import { useChat } from "./use-chat.js";
import { useHostInfo } from "./use-host-info.js";
import { modelKey, parseModelKey, useModels } from "./use-models.js";
import { useSessions } from "./use-sessions.js";

// The forms load when the user opens the settings.
const SettingsView = lazy(() => import("./settings-view.js"));

export interface ChatFeatures {
  /** The list of sessions with search, rename and delete. Default true. */
  sessions?: boolean;
  /** The page where the user adds model providers. Shown only on a host that has them. Default true. */
  settings?: boolean;
  /** The model choice next to the send button. Default true. */
  modelPicker?: boolean;
  /**
   * Images with a message, chosen or pasted. Shown on a host that takes
   * images, for a model that reads them. Default true.
   */
  attachments?: boolean;
  /**
   * A choice of how much the model reasons, next to the model choice: the
   * host's default, off, low, medium or high. Shown on a host that takes a
   * level, for a model that reasons. Default false: runs then use the host's
   * `thinkingLevel`.
   */
  thinking?: boolean;
  /**
   * Floating layout: the button in the corner that opens and closes the
   * window. Default true. Without it, open the window with the handle from a
   * control of your own, and give that control the focus back in
   * `onOpenChange` when the window closes.
   */
  launcher?: boolean;
}

export interface ChatOptions {
  client: HarnessClient;
  /**
   * `"inline"` fills the element it is in, which needs a height. `"floating"`
   * is a button in the corner of the page that opens a window. Default
   * `"inline"`.
   */
  layout?: "inline" | "floating";
  /** The language of the labels. `"auto"` follows the browser. Default `"auto"`. */
  locale?: Locale | "auto";
  /** Replacements for single labels, by key, such as `"composer.placeholder"`. */
  labels?: Partial<Labels>;
  /** `"auto"` follows the system setting. Default `"auto"`. */
  theme?: "light" | "dark" | "auto";
  /**
   * Design tokens: colours, type, radius, spacing and sizes. Each sets the
   * `--pi-*` custom property of the same name, and wins over what the page's
   * CSS set.
   */
  tokens?: ChatTokens;
  features?: ChatFeatures;
  /** Your own drawing of a kind of part, of one tool's calls, or of the question before a call. */
  renderers?: PartRenderers;
  /**
   * Your own content in fixed places of the chat: an empty conversation,
   * below each answer, and the header.
   */
  slots?: ChatSlots;
  /**
   * Style sheets for what `slots` and `renderers` draw, such as the
   * application's own CSS. With them, each piece of that content is drawn in
   * a shadow root of its own that holds these sheets and nothing of the
   * chat's: they style that content and not the chat, and the chat's styles
   * do not reach it. Inherited properties, such as the font and the text
   * colour, and the `--pi-*` custom properties still reach it, and `::part()`
   * from the page no longer does. A string is CSS text without `@import`. A
   * `CSSStyleSheet` has to belong to the chat's document.
   */
  styles?: ChatStyles;
  /** Buttons in an empty conversation. Each sends its text as the user's message. */
  suggestions?: readonly ChatSuggestion[];
  /**
   * Called with the chat's state when it mounts and whenever the state
   * changes: the session on screen, its run's status, and whether a tool call
   * waits for the user's answer.
   */
  onStateChange?: (state: ChatState) => void;
  /** Images in replies load only from these origins, for example `https://cdn.example.com`. */
  media?: { allowedOrigins?: readonly string[] };
  /**
   * Draws interface the model generates, from `createA2uiRenderer` of
   * `@pi-web-harness/a2ui/react`. Off by default: without it answers are text, and
   * none of that code is loaded. The host has to offer A2UI as well.
   */
  a2ui?: A2uiRenderer;
  /** Floating layout: whether the window starts open. Default false. */
  defaultOpen?: boolean;
  /** Floating layout: called when the window opens or closes. */
  onOpenChange?: (open: boolean) => void;
  /**
   * The kinds of endpoint the settings offer. Default: the kinds the host
   * reports, or both compatible kinds from a host that does not say. Pass a
   * list to offer fewer.
   */
  providerKinds?: Exclude<ProviderKind, "builtin">[];
  /**
   * Called with the base URL when the user saves a provider. An extension
   * passes `requestEndpointPermission` here.
   */
  requestAccess?: (baseUrl: string) => Promise<boolean>;
}

/** What an application can tell a mounted chat to do. */
export interface ChatHandle {
  /** Floating layout: show the window. */
  open(): void;
  /** Floating layout: hide the window. */
  close(): void;
  /** Send a message as the user, in the session on screen. Resolves to whether the host accepted it. */
  send(text: string): Promise<boolean>;
  /** Show an empty conversation. The session is created with its first message. */
  newSession(): void;
  /** Show one of the user's sessions. */
  select(sessionId: string): void;
}

const NO_FEATURES: ChatFeatures = {};

/**
 * The chat itself, without the shadow root around it. `Chat` and `mountChat`
 * provide that root. Use this directly only inside a shadow root that adopted
 * the styles with `adoptChatStyles`.
 */
export const ChatView = forwardRef<ChatHandle, ChatOptions>(function ChatView(
  {
    client,
    layout = "inline",
    locale = "auto",
    labels,
    theme = "auto",
    tokens,
    features = NO_FEATURES,
    renderers,
    slots,
    styles,
    suggestions,
    onStateChange,
    media,
    a2ui,
    defaultOpen = false,
    onOpenChange,
    providerKinds,
    requestAccess,
  },
  ref,
) {
  const language = locale === "auto" ? browserLocale() : locale;
  const t = useMemo(
    () => createTranslator(language, labels),
    [language, labels],
  );
  const floating = layout === "floating";
  const [open, setOpen] = useState(defaultOpen);
  // A floating chat does nothing until it is first opened, then keeps its state while hidden.
  const [used, setUsed] = useState(defaultOpen);
  const visible = !floating || open;
  const active = !floating || used;

  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<"chat" | "settings">("chat");
  const [sidebar, setSidebar] = useState(false);
  const [draft, setDraft] = useState("");
  const [images, setImages] = useState<DraftImage[]>([]);
  // What the user picked for the session on screen. Null follows the session's last model.
  const [choice, setChoice] = useState<string | null>(null);
  // The reasoning level the user picked, for every session. "" leaves it to the host.
  const [thinking, setThinking] =
    useState<NonNullable<ComposerProps["thinking"]>>("");
  const input = useRef<HTMLTextAreaElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const frame = useRef<HTMLElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const gear = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);

  const list = useSessions(client);
  const info = useHostInfo(client);
  const { models, defaultModel } = useModels(client);
  const select = useCallback((id: string | null) => {
    setSelected(id);
    setChoice(null);
    setView("chat");
    setSidebar(false);
  }, []);
  const can = (capability: string) =>
    info?.capabilities.includes(capability) ?? false;
  const chat = useChat(client, selected, {
    onSession: setSelected,
    a2ui: a2ui?.capabilities,
  });
  const { session, running } = chat;
  const sessionId = session?.id;
  const attachment = useCallback(
    (id: string) => client.attachments.get(sessionId ?? "", id),
    [client, sessionId],
  );

  // The newest session opens first, as the place the user most likely left off.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || list.status !== "ready") return;
    opened.current = true;
    if (list.sessions[0])
      setSelected((current) => current ?? list.sessions[0].id);
  }, [list.status, list.sessions]);
  // The session on screen was deleted, here or in another tab.
  useEffect(() => {
    if (chat.deleted) select(null);
  }, [chat.deleted, select]);

  const show = useCallback(
    (next: boolean) => {
      setOpen(next);
      if (next) setUsed(true);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );
  // Opening puts the cursor where the user will type. Closing gives it back to the button.
  const wasVisible = useRef(visible);
  useLayoutEffect(() => {
    if (floating && visible !== wasVisible.current)
      (visible ? input.current : launcher.current)?.focus();
    wasVisible.current = visible;
  }, [floating, visible]);

  // A control that leaves the screen takes the keyboard focus with it. Give
  // the focus to what replaced it, unless the user is busy elsewhere on the page.
  const refocus = useCallback((target: HTMLElement | null | undefined) => {
    const section = frame.current;
    if (!section || !target) return;
    const root = section.getRootNode() as Document | ShadowRoot;
    const page = section.ownerDocument;
    const lost = page.activeElement === page.body;
    const ours = "host" in root && page.activeElement === root.host;
    if (lost || ours) target.focus();
  }, []);
  const lastView = useRef(view);
  useLayoutEffect(() => {
    if (view !== lastView.current)
      refocus(view === "settings" ? back.current : gear.current);
    lastView.current = view;
  }, [view, refocus]);
  const lastSidebar = useRef(sidebar);
  useLayoutEffect(() => {
    if (sidebar !== lastSidebar.current)
      refocus(sidebar ? drawer.current?.querySelector("input") : menu.current);
    lastSidebar.current = sidebar;
  }, [sidebar, refocus]);

  const keys = models.map((model) =>
    modelKey({ providerId: model.providerId, modelId: model.id }),
  );
  const remembered = session?.model ? modelKey(session.model) : "";
  // A model that no longer exists falls back to the default, instead of failing the next run.
  const known = [choice, remembered].find(
    (key) => key !== null && key !== undefined && keys.includes(key),
  );
  const model = choice === "" ? "" : (known ?? "");

  // The model the next message goes to, when the host says what it reads.
  const target = models.find((item) =>
    model
      ? modelKey({ providerId: item.providerId, modelId: item.id }) === model
      : item.isDefault,
  );
  const attaching =
    features.attachments !== false &&
    can("images") &&
    (target?.input.includes("image") ?? true);
  const reasoning =
    features.thinking === true &&
    can("thinking") &&
    (target?.reasoning ?? true);
  const level = (reasoning && thinking) || undefined;

  const { send: start } = chat;
  const send = useCallback(
    async (text: RunInput, attached?: readonly DraftImage[]) => {
      const accepted = await start(text, {
        model: parseModelKey(model),
        images: attached,
        thinkingLevel: level,
      });
      return accepted;
    },
    [start, model, level],
  );
  // What the user does in generated interface is the input of the next run.
  const act = useCallback(
    (message: unknown) => {
      void send({ kind: "a2ui.action", message });
    },
    [send],
  );
  // Sending as the user, from the application. One function for as long as
  // the chat is mounted, so that what is drawn with it is not drawn again.
  const say = useRef((_text: string) => Promise.resolve(false));
  say.current = (text) => {
    if (floating) show(true);
    setView("chat");
    return send(text);
  };
  const sendText = useCallback((text: string) => say.current(text), []);
  useImperativeHandle(
    ref,
    () => ({
      open: () => show(true),
      close: () => show(false),
      send: sendText,
      newSession: () => select(null),
      select,
    }),
    [select, sendText, show],
  );

  const waiting = chat.approvals.length > 0;
  const state = useMemo<ChatState>(
    () => ({ sessionId: selected, status: chat.status, waiting }),
    [selected, chat.status, waiting],
  );
  const changed = useRef(onStateChange);
  changed.current = onStateChange;
  // A block, so that what the application's function returns is not taken for a cleanup.
  useEffect(() => {
    changed.current?.(state);
  }, [state]);
  const slotProps = useMemo<SlotProps>(
    () => ({ ...state, send: sendText }),
    [state, sendText],
  );
  const HeaderActions = slots?.headerActions;
  const EmptyState = slots?.emptyState;
  const empty =
    EmptyState || suggestions?.length ? (
      <div className="pi-empty" data-slot="empty-state">
        {EmptyState ? (
          <Own>
            <EmptyState {...slotProps} />
          </Own>
        ) : (
          <p className="pi-note">{t("chat.empty")}</p>
        )}
        {!!suggestions?.length && (
          <ul className="pi-suggestions" aria-label={t("chat.suggestions")}>
            {suggestions.map((suggestion) => (
              <li key={suggestion.label}>
                <button
                  type="button"
                  className="pi-button"
                  data-quiet=""
                  data-testid="suggestion"
                  disabled={!suggestion.onSelect && !chat.canSend}
                  onClick={() => {
                    if (suggestion.onSelect) return suggestion.onSelect();
                    // The button leaves with the empty conversation. The field is where the user goes on.
                    input.current?.focus();
                    void sendText(suggestion.text ?? suggestion.label);
                  }}
                >
                  {suggestion.label}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    ) : undefined;

  const settings =
    features.settings !== false &&
    (info?.capabilities.includes("providers") ?? false);
  const title = session?.title || t("chat.title");
  const style = useMemo(() => tokenStyle(tokens), [tokens]);
  return (
    <TextContext.Provider value={t}>
      <StylesContext.Provider value={styles}>
        <div
          className="pi-root"
          data-theme={theme}
          data-layout={layout}
          lang={language}
          // Set through the CSS object model, which a Content Security Policy
          // without inline styles allows.
          style={style}
        >
          {floating && features.launcher !== false && (
            <button
              ref={launcher}
              type="button"
              className="pi-launcher"
              // Parts the page can style: whether a run is going, and whether it waits for the user.
              part={`launcher${chat.running ? " launcher-busy" : ""}${waiting ? " launcher-waiting" : ""}`}
              data-testid="chat-launcher"
              aria-expanded={open}
              aria-label={t(open ? "chat.close" : "chat.open")}
              title={t(open ? "chat.close" : "chat.open")}
              onClick={() => show(!open)}
            >
              {open ? <CloseIcon /> : <ChatIcon />}
            </button>
          )}
          {active && (
            <section
              ref={frame}
              className="pi-window"
              part="window"
              data-testid="chat-window"
              role={floating ? "dialog" : undefined}
              aria-label={t("chat.label")}
              hidden={!visible}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || event.defaultPrevented) return;
                if (sidebar) setSidebar(false);
                else if (view === "settings") setView("chat");
                else if (floating) show(false);
              }}
            >
              <header className="pi-header" part="header">
                {view === "settings" ? (
                  <button
                    ref={back}
                    type="button"
                    className="pi-icon"
                    data-testid="settings-back"
                    aria-label={t("settings.back")}
                    title={t("settings.back")}
                    onClick={() => setView("chat")}
                  >
                    <BackIcon />
                  </button>
                ) : (
                  features.sessions !== false && (
                    <button
                      ref={menu}
                      type="button"
                      className="pi-icon pi-menu"
                      data-testid="sessions-toggle"
                      aria-label={t("sessions.toggle")}
                      title={t("sessions.toggle")}
                      aria-expanded={sidebar}
                      onClick={() => setSidebar(!sidebar)}
                    >
                      <MenuIcon />
                    </button>
                  )
                )}
                <h2 className="pi-title" data-testid="chat-title">
                  {view === "settings" ? t("settings.open") : title}
                </h2>
                {view === "chat" && (
                  <span
                    className="pi-status"
                    role="status"
                    data-testid="run-status"
                    data-status={chat.status}
                    data-run={chat.run?.id}
                  >
                    {t(`status.${chat.status}`)}
                  </span>
                )}
                {view === "chat" && HeaderActions && (
                  <div className="pi-header-actions" data-slot="header-actions">
                    <Own>
                      <HeaderActions {...slotProps} />
                    </Own>
                  </div>
                )}
                {view === "chat" && (
                  <button
                    type="button"
                    className="pi-icon"
                    data-testid="chat-new"
                    aria-label={t("sessions.new")}
                    title={t("sessions.new")}
                    onClick={() => {
                      select(null);
                      input.current?.focus();
                    }}
                  >
                    <PlusIcon />
                  </button>
                )}
                {settings && view === "chat" && (
                  <button
                    ref={gear}
                    type="button"
                    className="pi-icon"
                    data-testid="settings-open"
                    aria-label={t("settings.open")}
                    title={t("settings.open")}
                    onClick={() => {
                      setSidebar(false);
                      setView("settings");
                    }}
                  >
                    <GearIcon />
                  </button>
                )}
                {floating && (
                  <button
                    type="button"
                    className="pi-icon"
                    data-testid="chat-close"
                    aria-label={t("chat.close")}
                    title={t("chat.close")}
                    onClick={() => show(false)}
                  >
                    <CloseIcon />
                  </button>
                )}
              </header>
              <div className="pi-body">
                {features.sessions !== false && view === "chat" && (
                  <>
                    <nav
                      ref={drawer}
                      className="pi-sidebar"
                      part="sidebar"
                      data-open={sidebar}
                      aria-label={t("sessions.title")}
                    >
                      <SessionList
                        client={client}
                        list={list}
                        selected={selected}
                        onSelect={select}
                        onNew={() => {
                          select(null);
                          input.current?.focus();
                        }}
                        onDeleted={(id) => {
                          if (id === selected) select(null);
                        }}
                      />
                    </nav>
                    {sidebar && (
                      <button
                        type="button"
                        className="pi-scrim"
                        tabIndex={-1}
                        aria-label={t("sessions.toggle")}
                        onClick={() => setSidebar(false)}
                      />
                    )}
                  </>
                )}
                {view === "settings" ? (
                  <Suspense fallback={null}>
                    <SettingsView
                      client={client}
                      kinds={providerKinds}
                      requestAccess={requestAccess}
                    />
                  </Suspense>
                ) : (
                  <div className="pi-main">
                    <Transcript
                      session={session}
                      error={chat.error}
                      renderers={renderers}
                      allowedOrigins={media?.allowedOrigins}
                      a2ui={a2ui}
                      interactive={chat.canSend}
                      onAction={act}
                      attachment={attachment}
                      empty={empty}
                      afterAnswer={slots?.afterAnswer}
                      send={sendText}
                    />
                    {can("resume") && (
                      <ResumeRun
                        key={chat.run?.id}
                        run={chat.run}
                        disabled={chat.pending}
                        onResume={(decisions) => {
                          void chat.resume(decisions, {
                            thinkingLevel: level,
                          });
                        }}
                      />
                    )}
                    <Approvals
                      approvals={chat.approvals}
                      onDecide={(approval, decision, remember) =>
                        chat.decide(approval.id, decision, remember)
                      }
                      renderer={renderers?.approval}
                    />
                    <Composer
                      value={draft}
                      onChange={setDraft}
                      onSend={() => {
                        const text = draft;
                        const attached = attaching ? images : [];
                        setDraft("");
                        setImages([]);
                        void send(text, attached).then((accepted) => {
                          // What could not be sent goes back into the field.
                          if (!accepted) {
                            setDraft((now) => now || text);
                            setImages((now) => (now.length ? now : attached));
                          }
                        });
                      }}
                      images={attaching ? images : undefined}
                      onImages={attaching ? setImages : undefined}
                      onCancel={chat.cancel}
                      disabled={!chat.canSend}
                      running={running}
                      models={features.modelPicker === false ? [] : models}
                      defaultModel={defaultModel}
                      model={model}
                      onModel={setChoice}
                      thinking={thinking}
                      onThinking={reasoning ? setThinking : undefined}
                      inputRef={input}
                    />
                  </div>
                )}
              </div>
            </section>
          )}
        </div>
      </StylesContext.Provider>
    </TextContext.Provider>
  );
});

export interface ChatProps extends ChatOptions {
  /** A class for the element that holds the chat, to size and place it. */
  className?: string;
  /**
   * The nonce of the page's Content Security Policy. Needed only in a browser
   * without constructable stylesheets, where the styles go into a `style`
   * element.
   */
  nonce?: string;
}

/**
 * A complete chat: sessions, transcript, composer and settings. It renders
 * into a shadow root, so the page's styles do not change it and its styles do
 * not change the page. Colours, type, radius and spacing are design tokens,
 * set with the `tokens` option or the `--pi-*` custom properties, and
 * `::part()` reaches the window, header, sidebar, transcript, composer and
 * launcher.
 */
export const Chat = forwardRef<ChatHandle, ChatProps>(function Chat(
  { className, nonce, ...options },
  ref,
) {
  const host = useRef<HTMLDivElement>(null);
  const [root, setRoot] = useState<ShadowRoot | null>(null);
  useLayoutEffect(() => {
    if (host.current) setRoot(chatRoot(host.current, nonce));
  }, [nonce]);
  return (
    <div ref={host} className={className} data-pi-web-chat="">
      {root && createPortal(<ChatView ref={ref} {...options} />, root)}
    </div>
  );
});
