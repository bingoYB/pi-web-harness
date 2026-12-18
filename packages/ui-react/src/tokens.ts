import type { CSSProperties } from "react";

// The chat's design tokens, with their defaults: the light one, and for a
// token that differs in the dark theme, the dark one. Each token is a CSS
// custom property named `--pi-` and the token's name in kebab case, so
// `colorAccent` is `--pi-color-accent`, and its dark twin `colorAccentDark` is
// `--pi-color-accent-dark`. A default may be worked out from other tokens,
// written with their private names (`--_` and the name without `color-`), so
// that changing the accent also changes what is mixed from it.
const TOKENS = {
  colorBg: ["#ffffff", "#1a1b1e"],
  colorSurface: ["#f8f9fa", "#212226"],
  colorHover: ["#f1f3f5", "#2c2e33"],
  colorText: ["#212529", "#e9ecef"],
  colorMuted: ["#666d75", "#a1a5ab"],
  colorBorder: ["#dee2e6", "#373a40"],
  colorAccent: ["#1971c2", "#4dabf7"],
  colorOnAccent: ["#ffffff", "#0b1f33"],
  colorAccentSoft: [
    "color-mix(in srgb, var(--_accent) 10%, var(--_bg))",
    "color-mix(in srgb, var(--_accent) 16%, var(--_bg))",
  ],
  // The user's messages take the accent. In the dark theme they keep the
  // light accent, which white text reads well on.
  colorUser: [
    "var(--_accent)",
    "var(--pi-color-user, var(--pi-color-accent, #1971c2))",
  ],
  colorOnUser: [
    "var(--_on-accent)",
    "var(--pi-color-on-user, var(--pi-color-on-accent, #ffffff))",
  ],
  colorAssistant: ["#f1f3f5", "#25262b"],
  colorCode: ["#ffffff", "#141517"],
  colorDanger: ["#c92a2a", "#ff8787"],
  colorDangerSoft: [
    "color-mix(in srgb, var(--_danger) 8%, var(--_bg))",
    "color-mix(in srgb, var(--_danger) 12%, var(--_bg))",
  ],
  colorTokenString: ["#2b7a3b", "#8ce99a"],
  colorTokenNumber: ["#c2410c", "#ffc078"],
  colorTokenKeyword: ["#7048e8", "#b197fc"],
  font: [
    'system-ui, -apple-system, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif',
  ],
  fontMono: ["ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"],
  fontSize: ["14px"],
  lineHeight: ["1.6"],
  radius: ["8px"],
  radiusSmall: ["calc(var(--_radius) * 0.75)"],
  radiusLarge: ["calc(var(--_radius) * 2)"],
  space: ["4px"],
  shadow: ["0 8px 30px rgb(0 0 0 / 0.12)", "0 8px 30px rgb(0 0 0 / 0.5)"],
  sidebarWidth: ["260px"],
  windowWidth: ["400px"],
  windowHeight: ["640px"],
  zIndex: ["2147483000"],
  maxHeight: ["100vh"],
} as const;

type Tokens = typeof TOKENS;
type Name = keyof Tokens;
/** The tokens that have a twin for the dark theme. */
type Themed = {
  [K in Name]: Tokens[K] extends readonly [string, string] ? K : never;
}[Name];

/**
 * Values for the chat's design tokens. Each one sets the CSS custom property
 * of the same name: `colorAccent` sets `--pi-color-accent`. A token with a
 * dark twin, such as `colorAccentDark`, is used in the dark theme in its
 * place. A token left out keeps what the page's CSS set, or the default.
 */
export type ChatTokens = Partial<Record<Name | `${Themed}Dark`, string>>;

const kebab = (name: string) =>
  name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** The declarations of the private properties the stylesheet reads, for one theme. */
export function tokenDeclarations(dark: boolean): string {
  let css = "";
  for (const [name, values] of Object.entries(TOKENS) as [
    Name,
    readonly string[],
  ][]) {
    if (dark && values.length < 2) continue;
    const property = kebab(name);
    css += `--_${property.replace(/^color-/, "")}: var(--pi-${property}${dark ? "-dark" : ""}, ${values[dark ? 1 : 0]});`;
  }
  return css;
}

/**
 * The custom properties for a set of token values, as a style object. Names
 * that are not tokens are left out, and so are values that are not strings.
 */
export function tokenStyle(tokens?: ChatTokens): CSSProperties | undefined {
  if (!tokens) return undefined;
  const style: Record<string, string> = {};
  for (const [name, value] of Object.entries(tokens)) {
    const base = name.endsWith("Dark") ? name.slice(0, -4) : name;
    const known = Object.hasOwn(TOKENS, base)
      ? (TOKENS[base as Name] as readonly string[])
      : undefined;
    if (!known || typeof value !== "string") continue;
    if (base !== name && known.length < 2) continue;
    style[`--pi-${kebab(name)}`] = value;
  }
  return style as CSSProperties;
}
