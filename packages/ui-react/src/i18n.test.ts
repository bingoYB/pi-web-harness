import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  catalogs,
  createTranslator,
  en,
  type MessageKey,
  matchLocale,
  zhCN,
} from "./i18n.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const sources = readdirSync(here)
  .filter((name) => /\.tsx?$/.test(name) && !name.includes(".test."))
  .map((name) => ({ name, text: readFileSync(`${here}${name}`, "utf8") }));
const placeholders = (text: string) =>
  [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

describe("the message catalog", () => {
  it("has every message in every language, with the same values to fill in", () => {
    for (const [locale, messages] of Object.entries(catalogs)) {
      expect(Object.keys(messages).sort(), locale).toEqual(
        Object.keys(en).sort(),
      );
      for (const key of Object.keys(en) as MessageKey[]) {
        expect(messages[key].trim(), `${locale} ${key}`).not.toBe("");
        expect(placeholders(messages[key]), `${locale} ${key}`).toEqual(
          placeholders(en[key]),
        );
      }
    }
  });

  it("is where every label of the components comes from", () => {
    // The panel from v0.1 is kept as it was until it is removed.
    const legacy = ["i18n.ts", "session-panel.tsx"];
    for (const { name, text } of sources) {
      if (legacy.includes(name)) continue;
      // A label written into a component would show in one language only.
      expect(text.match(/[㐀-鿿]/g), name).toBeNull();
    }
  });

  it("has no message that nothing shows", () => {
    const code = sources
      .filter(({ name }) => name !== "i18n.ts")
      .map(({ text }) => text)
      .join("\n");
    // Keys that are put together from a value, such as a run's status.
    const families = [...code.matchAll(/t\(\s*`([a-z.]+\.)\$\{/gi)].map(
      (match) => match[1],
    );
    const unused = (Object.keys(en) as MessageKey[]).filter(
      (key) =>
        !code.includes(`"${key}"`) &&
        !families.some((family) => key.startsWith(family)),
    );
    expect(unused).toEqual([]);
  });

  it("lets an application replace single messages", () => {
    const t = createTranslator("en", { "composer.send": "Ask" });
    expect(t("composer.send")).toBe("Ask");
    expect(t("composer.stop")).toBe(en["composer.stop"]);
    expect(createTranslator("zh-CN")("composer.send")).toBe(
      zhCN["composer.send"],
    );
  });

  it("fills in values and leaves unknown ones visible", () => {
    const t = createTranslator("en", { "usage.run": "{usage} / {missing}" });
    expect(t("usage.run", { usage: "3 in" })).toBe("3 in / {missing}");
    expect(t("sessions.rename", { title: "{title}" })).toBe("Rename “{title}”");
  });

  it("picks the language that fits a browser's tag", () => {
    expect(matchLocale("zh-TW")).toBe("zh-CN");
    expect(matchLocale("ZH")).toBe("zh-CN");
    expect(matchLocale("en-GB")).toBe("en");
    expect(matchLocale("fr")).toBe("en");
    expect(matchLocale(undefined)).toBe("en");
  });
});
