import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createTranslator, TextContext } from "./i18n.js";
import { Markdown } from "./markdown-view.js";

const html = (text: string, allowedOrigins?: string[]) =>
  renderToStaticMarkup(
    <TextContext.Provider value={createTranslator("en")}>
      <Markdown text={text} allowedOrigins={allowedOrigins} />
    </TextContext.Provider>,
  );

describe("model output as formatted text", () => {
  it("never turns the model's markup into elements", () => {
    const out = html(
      'Hello <script>alert(1)</script> <img src=x onerror="alert(2)"> <a href="javascript:alert(3)">x</a>\n\n<iframe src="https://evil.test"></iframe>',
    );
    expect(out).not.toMatch(/<script|<img|<iframe|<a /);
    expect(out).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(out).toContain("&lt;iframe");
  });

  it("opens links in a new tab without handing over the opener", () => {
    expect(html("[site](https://x.test/a)")).toContain(
      '<a href="https://x.test/a" target="_blank" rel="noopener noreferrer nofollow">site</a>',
    );
  });

  it("drops a link it may not follow and keeps its text", () => {
    const out = html(
      "[run](javascript:alert(1)) [data](data:text/html,x) [local](/admin)",
    );
    expect(out).not.toContain("<a ");
    expect(out).not.toMatch(/javascript:|data:text/);
    expect(out).toContain("run");
    expect(out).toContain("local");
  });

  it("loads an image only from an allowed origin", () => {
    const blocked = html("![chart](https://evil.test/p.png?q=secret)");
    expect(blocked).not.toContain("<img");
    // The address stays available as a link, so loading it is the reader's choice.
    expect(blocked).toContain('href="https://evil.test/p.png?q=secret"');
    expect(blocked).toContain("Image from evil.test was not loaded: chart");

    const allowed = html("![chart](https://cdn.x.test/p.png)", [
      "https://cdn.x.test",
    ]);
    expect(allowed).toContain('<img src="https://cdn.x.test/p.png"');
    expect(allowed).toContain('referrerPolicy="no-referrer"');
    expect(html("![x](javascript:alert(1))")).not.toMatch(/<img|javascript:/);
  });

  it("draws code, lists and tables", () => {
    const out = html(
      "## Plan\n\n1. first\n2. `second`\n\n```js\nconst a = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |",
    );
    // Headings in a reply start two levels down, below the window's own title.
    expect(out).toContain("<h4>Plan</h4>");
    expect(out).toContain('<ol start="1"><li>first</li>');
    expect(out).toContain("<code>second</code>");
    expect(out).toContain('<code data-language="js">const a = 1;</code>');
    expect(out).toContain('<th scope="col">a</th>');
    expect(out).toContain("<td>2</td>");
  });
});
