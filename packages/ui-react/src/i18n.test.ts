import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  catalogs,
  createTranslator,
  en,
  type LabelKey,
  matchLocale,
  zhCN,
} from "./i18n.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const sources = readdirSync(here)
  .filter((name) => /\.tsx?$/.test(name) && !name.includes(".test."))
  .map((name) => ({ name, text: readFileSync(`${here}${name}`, "utf8") }));
const placeholders = (text: string) =>
  [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();

describe("the label catalog", () => {
  it("has every label in every language, with the same values to fill in", () => {
    for (const [locale, labels] of Object.entries(catalogs)) {
      expect(Object.keys(labels).sort(), locale).toEqual(
        Object.keys(en).sort(),
      );
      for (const key of Object.keys(en) as LabelKey[]) {
        expect(labels[key].trim(), `${locale} ${key}`).not.toBe("");
        expect(placeholders(labels[key]), `${locale} ${key}`).toEqual(
          placeholders(en[key]),
        );
      }
    }
  });

  it("is where every label of the components comes from", () => {
    for (const { name, text } of sources) {
      // The catalog itself is where the other language is written.
      if (name === "i18n.ts") continue;
      // A label written into a component would show in one language only.
      expect(text.match(/[㐀-鿿]/g), name).toBeNull();
    }
  });

  it("has no label that nothing shows", () => {
    const code = sources
      .filter(({ name }) => name !== "i18n.ts")
      .map(({ text }) => text)
      .join("\n");
    // Keys that are put together from a value, such as a run's status.
    const families = [...code.matchAll(/t\(\s*`([a-z.]+\.)\$\{/gi)].map(
      (match) => match[1],
    );
    const unused = (Object.keys(en) as LabelKey[]).filter(
      (key) =>
        !code.includes(`"${key}"`) &&
        !families.some((family) => key.startsWith(family)),
    );
    expect(unused).toEqual([]);
  });

  it("lets an application replace single labels", () => {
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
