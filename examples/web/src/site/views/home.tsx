import { useLang, useT } from "../i18n";
import { ArrowIcon, SparkIcon, ToolIcon } from "../icons";
import { href } from "../router";
import { TOOL_IDS, TOOLS } from "../tools";

export function Home({ onAssistant }: { onAssistant?: () => void }) {
  const t = useT();
  const lang = useLang();
  return (
    <div className="home">
      <header className="hero">
        <h1 id="page-title" tabIndex={-1}>
          {t("home.title")}
        </h1>
        <p className="lead">{t("home.lead")}</p>
        <div className="actions">
          <a
            className="button primary"
            href={href({ page: "tool", tool: "json" })}
          >
            {t("home.start")}
            <ArrowIcon />
          </a>
          {onAssistant && (
            <button type="button" className="button" onClick={onAssistant}>
              <SparkIcon />
              {t("home.askAssistant")}
            </button>
          )}
        </div>
      </header>
      <section aria-labelledby="tools-title">
        <h2 id="tools-title" className="section-title">
          {t("home.toolsTitle")}
        </h2>
        <ul className="cards">
          {TOOL_IDS.map((id) => (
            <li key={id}>
              <a className="card" href={href({ page: "tool", tool: id })}>
                <span className="card-icon">
                  <ToolIcon id={id} size={22} />
                </span>
                <span className="card-title">{TOOLS[id].name[lang]}</span>
                <span className="card-text">{TOOLS[id].summary[lang]}</span>
              </a>
            </li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="about-title">
        <h2 id="about-title" className="section-title">
          {t("home.aboutTitle")}
        </h2>
        <div className="features">
          {(
            [
              ["home.byok.title", "home.byok.text"],
              ["home.ask.title", "home.ask.text"],
              ["home.local.title", "home.local.text"],
            ] as const
          ).map(([title, text]) => (
            <div key={title} className="feature">
              <h3>{t(title)}</h3>
              <p>{t(text)}</p>
            </div>
          ))}
        </div>
        <p className="developers">
          {t("home.developers")}{" "}
          <a href={href({ page: "examples" })}>{t("nav.examples")}</a>
          {lang === "en" ? "." : "。"}
        </p>
      </section>
    </div>
  );
}
