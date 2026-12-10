import { memo, type ReactNode, useEffect, useMemo, useState } from "react";
import type { Token } from "./highlight.js";
import { useText } from "./i18n.js";
import {
  type Block,
  type Inline,
  imageSource,
  parseMarkdown,
  safeLink,
} from "./markdown.js";

export interface MarkdownProps {
  text: string;
  /** Origins that images may be loaded from. Images from anywhere else are shown as links. */
  allowedOrigins?: readonly string[];
}

function CodeBlock({ lang, text }: { lang: string; text: string }) {
  const t = useText();
  const [tokens, setTokens] = useState<Token[] | null>(null);
  const [copied, setCopied] = useState(false);
  // The highlighter is loaded when the first code block appears.
  useEffect(() => {
    let active = true;
    import("./highlight.js")
      .then(({ highlight }) => {
        if (active) setTokens(highlight(text, lang));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [text, lang]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="pi-code">
      <div className="pi-code-bar">
        <span>{lang || t("code.label")}</span>
        <button
          type="button"
          onClick={() => {
            // Refused without permission or focus. There is nothing useful to say then.
            navigator.clipboard
              ?.writeText(text)
              .then(() => setCopied(true))
              .catch(() => undefined);
          }}
        >
          {copied ? t("action.copied") : t("action.copy")}
        </button>
      </div>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a block that scrolls has to be reachable by keyboard */}
      <pre tabIndex={0}>
        <code data-language={lang || undefined}>
          {tokens
            ? tokens.map((token, i) =>
                token.kind ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: tokens have no identity of their own
                  <span key={i} data-token={token.kind}>
                    {token.text}
                  </span>
                ) : (
                  token.text
                ),
              )
            : text}
        </code>
      </pre>
    </div>
  );
}

function BlockedImage({
  host,
  href,
  alt,
}: {
  host: string;
  href?: string;
  alt: string;
}) {
  const t = useText();
  // Something that is no web address leaves its description behind, and nothing else.
  if (!host || !href) return <span data-blocked-image="">{alt}</span>;
  // The address is offered as a link, so loading it is the reader's decision.
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      data-blocked-image=""
    >
      {t("media.blocked", { host })}
      {alt ? `: ${alt}` : ""}
    </a>
  );
}

function inlines(nodes: Inline[], allowed: readonly string[]): ReactNode[] {
  return nodes.map((node, i) => {
    const key = i;
    switch (node.type) {
      case "text":
        return node.text;
      case "break":
        return <br key={key} />;
      case "code":
        return <code key={key}>{node.text}</code>;
      case "strong":
        return <strong key={key}>{inlines(node.children, allowed)}</strong>;
      case "em":
        return <em key={key}>{inlines(node.children, allowed)}</em>;
      case "del":
        return <del key={key}>{inlines(node.children, allowed)}</del>;
      case "link": {
        const href = safeLink(node.href);
        const children = inlines(node.children, allowed);
        // An address that may not be followed leaves its text behind.
        return href ? (
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noopener noreferrer nofollow"
          >
            {children}
          </a>
        ) : (
          <span key={key}>{children}</span>
        );
      }
      case "image": {
        const source = imageSource(node.src, allowed);
        return "src" in source ? (
          <img
            key={key}
            src={source.src}
            alt={node.alt}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
          />
        ) : (
          <BlockedImage
            key={key}
            host={source.blocked}
            href={source.href}
            alt={node.alt}
          />
        );
      }
      default:
        return null;
    }
  });
}

function render(blocks: Block[], allowed: readonly string[]): ReactNode[] {
  return blocks.map((block, i) => {
    const key = i;
    switch (block.type) {
      case "paragraph":
        return <p key={key}>{inlines(block.children, allowed)}</p>;
      case "heading": {
        // The window has its own title, so headings in a reply start below it.
        const Tag = `h${Math.min(block.level + 2, 6)}` as "h3";
        return <Tag key={key}>{inlines(block.children, allowed)}</Tag>;
      }
      case "code":
        return <CodeBlock key={key} lang={block.lang} text={block.text} />;
      case "quote":
        return (
          <blockquote key={key}>{render(block.children, allowed)}</blockquote>
        );
      case "rule":
        return <hr key={key} />;
      case "list": {
        const items = block.items.map((item, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: list items have no identity of their own
          <li key={at}>
            {item.length === 1 && item[0].type === "paragraph"
              ? inlines(item[0].children, allowed)
              : render(item, allowed)}
          </li>
        ));
        return block.ordered ? (
          <ol key={key} start={block.start}>
            {items}
          </ol>
        ) : (
          <ul key={key}>{items}</ul>
        );
      }
      case "table":
        return (
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a table that scrolls has to be reachable by keyboard
          <div key={key} className="pi-table" tabIndex={0}>
            <table>
              <thead>
                <tr>
                  {block.head.map((cell, at) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: cells have no identity of their own
                    <th key={at} scope="col">
                      {inlines(cell, allowed)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, r) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity of their own
                  <tr key={r}>
                    {row.map((cell, at) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: cells have no identity of their own
                      <td key={at}>{inlines(cell, allowed)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      default:
        return null;
    }
  });
}

const NONE: readonly string[] = [];

/**
 * Model output as formatted text. Everything is built from elements this file
 * chooses: raw HTML in the text stays text, links are limited to `http`,
 * `https` and `mailto`, and remote images load only from allowed origins.
 */
export const Markdown = memo(function Markdown({
  text,
  allowedOrigins = NONE,
}: MarkdownProps) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return <div className="pi-md">{render(blocks, allowedOrigins)}</div>;
});

export default Markdown;
