import {
  type AnswerSlotProps,
  Chat,
  type ChatHandle,
  type ChatOptions,
  type ChatSlots,
  type ChatSuggestion,
  useModels,
} from "@pi-web/ui-react";
import { Fragment, useEffect, useMemo, useRef } from "react";
import { label, setLang, useLang, useT } from "./i18n";
import {
  AutoIcon,
  CloseIcon,
  LogoIcon,
  MoonIcon,
  SparkIcon,
  SunIcon,
  ToolIcon,
} from "./icons";
import { applyTheme, panel, type Theme, theme } from "./prefs";
import { href, type Route, useRoute } from "./router";
import { TOOL_IDS, TOOLS } from "./tools";
import { toolsUsed } from "./used";
import { Examples } from "./views/examples";
import { Home } from "./views/home";
import { ToolPage } from "./views/tool-page";

type Client = ChatOptions["client"];

/** Set when the user follows a link of the site, so that the page it opens takes the focus. */
let followed = false;
document.addEventListener("click", (event) => {
  const link = (event.target as Element | null)?.closest?.("a");
  if (!link) return;
  if (link.classList.contains("skip")) {
    // The hash holds the route, so the skip link moves the focus itself.
    event.preventDefault();
    document.getElementById("main")?.focus();
  } else if (link.getAttribute("href")?.startsWith("#/")) followed = true;
});

function ThemeSwitch() {
  const t = useT();
  const current = theme.use();
  const choices: [
    Theme,
    () => React.ReactNode,
    "theme.auto" | "theme.light" | "theme.dark",
  ][] = [
    ["auto", AutoIcon, "theme.auto"],
    ["light", SunIcon, "theme.light"],
    ["dark", MoonIcon, "theme.dark"],
  ];
  return (
    <fieldset className="segmented">
      <legend className="sr-only">{t("theme.label")}</legend>
      {choices.map(([value, Icon, label]) => (
        <button
          key={value}
          type="button"
          aria-pressed={current === value}
          aria-label={t(label)}
          title={t(label)}
          data-testid={`theme-${value}`}
          onClick={() => theme.set(value)}
        >
          <Icon />
        </button>
      ))}
    </fieldset>
  );
}

/** Below an answer: the site's tools it read or changed, as links to them. */
function ToolsUsed({ turn }: AnswerSlotProps) {
  const t = useT();
  const lang = useLang();
  const used = toolsUsed(turn);
  if (!used.length) return null;
  // Inside the chat's shadow root: site.css reaches these through their part names.
  return (
    <p part="tools-used" data-testid="tools-used">
      {t("assistant.used")}
      {used.map((id, i) => (
        <Fragment key={id}>
          {i > 0 && (lang === "en" ? ", " : "、")}
          <a part="tools-used-link" href={href({ page: "tool", tool: id })}>
            {TOOLS[id].name[lang]}
          </a>
        </Fragment>
      ))}
    </p>
  );
}

/** In the chat's header: close the panel, and give the focus to the button that opens it. */
function ClosePanel() {
  const t = useT();
  return (
    <button
      type="button"
      part="close-panel"
      data-testid="assistant-close"
      aria-label={t("assistant.close")}
      title={t("assistant.close")}
      onClick={() => {
        panel.set("closed");
        document
          .querySelector<HTMLElement>('[data-testid="assistant-toggle"]')
          ?.focus();
      }}
    >
      <CloseIcon />
    </button>
  );
}

/** The site's own content in the chat. Defined once, so the chat keeps what it drew. */
const SLOTS: ChatSlots = { afterAnswer: ToolsUsed, headerActions: ClosePanel };

/** The endpoint kinds the settings offer: every kind the host in harness.ts registers. */
const PROVIDER_KINDS: ChatOptions["providerKinds"] = [
  "openai-compatible",
  "anthropic-compatible",
  "openai-responses",
  "azure-openai",
];

/** The assistant: the whole chat, inline in a panel next to the tool. */
function Assistant({
  client,
  chat,
  failure,
}: {
  client: Client | null;
  chat: React.RefObject<ChatHandle | null>;
  failure?: string;
}) {
  const t = useT();
  const lang = useLang();
  const mode = theme.use();
  const messages = useMemo(
    () => ({
      "chat.empty": label("assistant.empty", lang),
      "composer.placeholder": label("assistant.placeholder", lang),
    }),
    [lang],
  );
  // What an empty conversation offers. Each one sends its label.
  const suggestions = useMemo<ChatSuggestion[]>(
    () => [
      { label: label("assistant.suggest.read", lang) },
      { label: label("assistant.suggest.open", lang) },
    ],
    [lang],
  );
  if (failure)
    return (
      <p className="assistant-note" role="alert">
        {t("assistant.failed")}
        {failure}
      </p>
    );
  if (!client) return null;
  return (
    <>
      <DemoNote client={client} />
      <Chat
        ref={chat}
        client={client}
        className="assistant-chat"
        layout="inline"
        locale={lang}
        theme={mode}
        messages={messages}
        suggestions={suggestions}
        slots={SLOTS}
        providerKinds={PROVIDER_KINDS}
      />
    </>
  );
}

/** Says so while the offline demo model answers, which is until the user adds a provider. */
function DemoNote({ client }: { client: Client }) {
  const t = useT();
  const { models, status } = useModels(client);
  if (status !== "ready" || models.length) return null;
  return (
    <p className="assistant-note" data-testid="demo-note">
      {t("assistant.demo")}
    </p>
  );
}

function title(route: Route, lang: "zh-CN" | "en", t: ReturnType<typeof useT>) {
  const page =
    route.page === "tool"
      ? TOOLS[route.tool].name[lang]
      : route.page === "examples"
        ? t("examples.title")
        : t("site.tagline");
  return `${page} · ${t("site.name")}`;
}

export function App({
  client,
  failure,
}: {
  client: Client | null;
  failure?: string;
}) {
  const route = useRoute();
  const t = useT();
  const lang = useLang();
  const mode = theme.use();
  const open = panel.use() === "open";
  const chat = useRef<ChatHandle>(null);

  useEffect(() => applyTheme(mode), [mode]);
  useEffect(() => {
    document.title = title(route, lang, t);
  });
  // A page the user went to takes the focus, as a new document would. A page
  // the assistant opened does not: the user is typing in the chat.
  useEffect(() => {
    if (!followed) return;
    followed = false;
    window.scrollTo(0, 0);
    document.getElementById("page-title")?.focus();
  }, [route]);

  const showAssistant = () => {
    panel.set("open");
    // The panel was hidden: wait for it to be laid out before typing goes there.
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>(".assistant-chat")
        ?.shadowRoot?.querySelector<HTMLElement>("textarea")
        ?.focus();
    });
  };
  const ask = client
    ? (text: string) => {
        panel.set("open");
        void chat.current?.send(text);
      }
    : undefined;

  const current = (target: Route) =>
    route.page === target.page &&
    (route.page !== "tool" ||
      (target.page === "tool" && route.tool === target.tool))
      ? "page"
      : undefined;

  return (
    <>
      <a className="skip" href="#main">
        {t("nav.skip")}
      </a>
      <header className="site-header">
        <a className="brand" href={href({ page: "home" })}>
          <LogoIcon />
          <span>{t("site.name")}</span>
        </a>
        <nav className="site-links" aria-label={t("site.name")}>
          <a
            className="site-link"
            href="#/"
            aria-current={current({ page: "home" })}
          >
            {t("nav.home")}
          </a>
          <a
            className="site-link"
            href="#/examples"
            aria-current={current({ page: "examples" })}
          >
            {t("nav.examples")}
          </a>
        </nav>
        <div className="header-actions">
          <button
            type="button"
            className="button quiet lang"
            data-testid="lang"
            lang={lang === "en" ? "zh-CN" : "en"}
            title={t("header.langLabel")}
            onClick={() => setLang(lang === "en" ? "zh-CN" : "en")}
          >
            {t("header.lang")}
          </button>
          <ThemeSwitch />
          <button
            type="button"
            className="button primary assistant-toggle"
            data-testid="assistant-toggle"
            aria-expanded={open}
            aria-controls="assistant"
            onClick={() => (open ? panel.set("closed") : showAssistant())}
          >
            <SparkIcon />
            <span className="label">{t("assistant.toggle")}</span>
          </button>
        </div>
      </header>
      <div className="site-body" data-assistant={open ? "open" : "closed"}>
        <nav className="tool-nav" aria-label={t("nav.tools")}>
          <ul>
            {TOOL_IDS.map((id) => (
              <li key={id}>
                <a
                  className="tool-link"
                  href={href({ page: "tool", tool: id })}
                  aria-current={current({ page: "tool", tool: id })}
                  data-testid={`nav-${id}`}
                >
                  <ToolIcon id={id} />
                  <span>{TOOLS[id].name[lang]}</span>
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <main id="main" tabIndex={-1}>
          {route.page === "tool" ? (
            <ToolPage key={route.tool} id={route.tool} onAsk={ask} />
          ) : route.page === "examples" ? (
            <Examples />
          ) : (
            <Home onAssistant={client ? showAssistant : undefined} />
          )}
          <footer className="site-footer">
            <p className="footer-line">{t("footer.local")}</p>
            <p className="footer-line">
              {t("footer.built")} · <a href="#/examples">{t("nav.examples")}</a>
            </p>
          </footer>
        </main>
        <aside
          id="assistant"
          className="assistant"
          aria-label={t("assistant.label")}
          hidden={!open}
        >
          <Assistant client={client} chat={chat} failure={failure} />
        </aside>
      </div>
    </>
  );
}
