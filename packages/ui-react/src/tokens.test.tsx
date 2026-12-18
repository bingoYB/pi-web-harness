import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatView } from "./chat.js";
import { chatStyles } from "./chat-styles.js";
import { type ChatTokens, tokenDeclarations, tokenStyle } from "./tokens.js";

/** A client for a chat drawn on a server: nothing is asked of it there. */
const client = new Proxy({}, { get: () => () => undefined }) as never;

describe("design tokens", () => {
  it("become the custom properties of the same name", () => {
    expect(
      tokenStyle({
        colorAccent: "#7048e8",
        colorAccentDark: "#b197fc",
        colorOnUser: "#ffffff",
        radiusLarge: "20px",
        fontSize: "15px",
        space: "5px",
        zIndex: "10",
      }),
    ).toEqual({
      "--pi-color-accent": "#7048e8",
      "--pi-color-accent-dark": "#b197fc",
      "--pi-color-on-user": "#ffffff",
      "--pi-radius-large": "20px",
      "--pi-font-size": "15px",
      "--pi-space": "5px",
      "--pi-z-index": "10",
    });
    expect(tokenStyle(undefined)).toBeUndefined();
  });

  it("leave out names that are not tokens, and values that are not text", () => {
    const tokens = {
      colorAccent: 12,
      colorPrimary: "red",
      radiusDark: "4px",
      toString: "x",
      constructor: "x",
      fontSizeDark: "20px",
    } as unknown as ChatTokens;
    // A dark twin exists only for a token whose default differs in the dark theme.
    expect(tokenStyle(tokens)).toEqual({});
  });

  it("are read by the stylesheet through private properties, for each theme", () => {
    const light = tokenDeclarations(false);
    expect(light).toContain("--_accent: var(--pi-color-accent, #1971c2);");
    expect(light).toContain("--_radius-large: var(--pi-radius-large, ");
    expect(light).toContain("--_font-size: var(--pi-font-size, 14px);");
    // What is mixed from the accent follows it.
    expect(light).toMatch(
      /--_accent-soft: var\(--pi-color-accent-soft, color-mix\(in srgb, var\(--_accent\)/,
    );
    const dark = tokenDeclarations(true);
    expect(dark).toContain("--_accent: var(--pi-color-accent-dark, #4dabf7);");
    expect(dark).not.toContain("--_radius");
    // In the dark theme the user's messages keep the light accent, unless told otherwise.
    expect(dark).toContain(
      "--_user: var(--pi-color-user-dark, var(--pi-color-user, var(--pi-color-accent, #1971c2)));",
    );
    expect(chatStyles).toContain(light);
    expect(chatStyles).toContain(dark);
  });

  it("every private property the stylesheet reads is declared", () => {
    const declared = new Set(
      [...chatStyles.matchAll(/(--_[a-z0-9-]+):/g)].map((match) => match[1]),
    );
    const read = new Set(
      [...chatStyles.matchAll(/var\((--_[a-z0-9-]+)\)/g)].map(
        (match) => match[1],
      ),
    );
    expect([...read].filter((name) => !declared.has(name))).toEqual([]);
  });

  it("are set on the chat's root by the tokens option", () => {
    const out = renderToStaticMarkup(
      <ChatView
        client={client}
        locale="en"
        tokens={{ colorAccent: "#7048e8", radius: "12px" }}
      />,
    );
    expect(out).toMatch(
      /class="pi-root"[^>]*style="--pi-color-accent:#7048e8;--pi-radius:12px"/,
    );
    expect(
      renderToStaticMarkup(<ChatView client={client} locale="en" />),
    ).not.toMatch(/class="pi-root"[^>]*style=/);
  });
});
