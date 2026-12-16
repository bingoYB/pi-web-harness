/** The languages of the site. The chat has the same two. */
export type Lang = "zh-CN" | "en";
/** A text in both languages, for what is written next to the code that uses it. */
export type Text = Record<Lang, string>;

/** Fill `{name}` placeholders. Values are text: nothing here is parsed as markup. */
export function fill(text: string, values: Record<string, string | number>) {
  return text.replace(/\{(\w+)\}/g, (match, name) =>
    name in values ? String(values[name]) : match,
  );
}
