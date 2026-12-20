import {
  A2uiSurface,
  createComponentImplementation,
  MarkdownComponentContext,
} from "@a2ui/react";
import { createFunctionImplementation, MessageProcessor } from "@a2ui/web_core";
import {
  AudioPlayerApi,
  basicCatalog,
  ImageApi,
  injectBasicCatalogStyles,
  OpenUrlApi,
  VideoApi,
} from "@a2ui/web_core/catalogs/basic/v1";
import {
  type A2uiLabels,
  type A2uiPartProps,
  type A2uiRenderer,
  Markdown,
} from "@pi-web-harness/ui-react";
import {
  type CSSProperties,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

type Processor = MessageProcessor<never>;
type Surface = Parameters<typeof A2uiSurface>[0]["surface"];
// biome-ignore lint/suspicious/noExplicitAny: catalogs hold components of any framework
type AnyCatalog = any;

export interface A2uiRendererOptions {
  media?: {
    /**
     * Origins that images, video and audio in generated interface may load
     * from, for example `https://cdn.example.com`. Default none: media is
     * replaced by a note that names the host it would have come from.
     */
    allowedOrigins?: readonly string[];
  };
  /**
   * Catalogs of your own, drawn besides the basic one. They are used as
   * given: what their components load and open is yours to decide.
   */
  catalogs?: AnyCatalog[];
}

interface Media {
  allowed: readonly string[];
  labels: A2uiLabels;
}
const MediaContext = createContext<Media | null>(null);

// Inside a component the chat's style sheet may not reach, so the note carries its own.
const NOTE: CSSProperties = {
  display: "inline-block",
  padding: "0.3em 0.5em",
  border: "1px dashed currentColor",
  borderRadius: 4,
  opacity: 0.75,
  fontSize: "0.9em",
};
const FIT = { scaleDown: "scale-down" } as Record<string, string>;

/** The address when media may load from it, or the host that is not allowed. */
function source(url: unknown, media: Media | null) {
  try {
    const parsed = new URL(typeof url === "string" ? url.trim() : "");
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
      return { blocked: "" };
    return media?.allowed.includes(parsed.origin)
      ? { src: parsed.href }
      : { blocked: parsed.host };
  } catch {
    return { blocked: "" };
  }
}

function Blocked({ host, text }: { host: string; text?: string }) {
  const media = useContext(MediaContext);
  return (
    <span style={NOTE} data-blocked={host}>
      {host && media ? media.labels.blocked(host) : (text ?? "")}
    </span>
  );
}

/** Draws what `children` makes of the address, or a note when its origin is not allowed. */
function Guarded({
  url,
  text,
  children,
}: {
  url: unknown;
  text?: string;
  children: (src: string) => ReactNode;
}) {
  const found = source(url, useContext(MediaContext));
  return found.src === undefined ? (
    <Blocked host={found.blocked ?? ""} text={text} />
  ) : (
    children(found.src)
  );
}

// The basic catalog's own media components load whatever address the model
// wrote. These load only from the origins the application allowed.
const SafeImage = createComponentImplementation(ImageApi, ({ props }) => (
  <Guarded url={props.url} text={props.description}>
    {(src) => (
      <img
        src={src}
        alt={props.description ?? ""}
        referrerPolicy="no-referrer"
        loading="lazy"
        style={{
          maxWidth: "100%",
          objectFit: (FIT[props.fit ?? ""] ??
            props.fit) as CSSProperties["objectFit"],
        }}
      />
    )}
  </Guarded>
));
// A poster is one more address to load, so it is left out.
const SafeVideo = createComponentImplementation(VideoApi, ({ props }) => (
  <Guarded url={props.url}>
    {(src) => (
      // biome-ignore lint/a11y/useMediaCaption: the model supplies no captions
      <video src={src} controls preload="none" style={{ maxWidth: "100%" }} />
    )}
  </Guarded>
));
const SafeAudio = createComponentImplementation(AudioPlayerApi, ({ props }) => (
  <Guarded url={props.url} text={props.description}>
    {(src) => (
      // biome-ignore lint/a11y/useMediaCaption: the model supplies no captions
      <audio src={src} controls preload="none" aria-label={props.description} />
    )}
  </Guarded>
));
const SAFE: Record<string, unknown> = {
  Image: SafeImage,
  Video: SafeVideo,
  AudioPlayer: SafeAudio,
};

/**
 * The basic catalog with the parts that reach outside replaced: media loads
 * only from allowed origins, and `openUrl` asks instead of opening.
 */
function safeCatalog(ask: (url: unknown) => void): AnyCatalog {
  const basic = basicCatalog as AnyCatalog;
  const openUrl = createFunctionImplementation(OpenUrlApi, (args) => {
    ask((args as { url?: unknown }).url);
  });
  return basic.copyWith({
    components: [...basic.components.values()].map(
      (component: { name: string }) => SAFE[component.name] ?? component,
    ),
    functions: [...basic.functions.values()].map((fn: { name: string }) =>
      fn.name === "openUrl" ? openUrl : fn,
    ),
  });
}

function Text({ markdown }: { markdown: string }) {
  const media = useContext(MediaContext);
  return <Markdown text={markdown} allowedOrigins={media?.allowed ?? []} />;
}

/**
 * Draws A2UI in the chat. Pass the result to `Chat` or `mountChat` as `a2ui`.
 * The host must offer A2UI too, with `createA2uiFormat` of `@pi-web-harness/a2ui/host`.
 *
 * What it draws is model output. A surface cannot load media from an origin
 * that is not allowed, cannot open a page without the user confirming the
 * address, and reaches the model only through the action the user presses.
 */
export function createA2uiRenderer(
  options: A2uiRendererOptions = {},
): A2uiRenderer {
  const allowed = options.media?.allowedOrigins ?? [];
  const extra = options.catalogs ?? [];

  // biome-ignore lint/correctness/noComponentHookFactories: one component per renderer, made once with its options
  function Part({ messages, interactive, onAction, labels }: A2uiPartProps) {
    const host = useRef<HTMLDivElement>(null);
    const live = useRef({ interactive, onAction });
    live.current = { interactive, onAction };
    const [link, setLink] = useState<string | null>(null);
    const [drawn, setDrawn] = useState<{
      surfaces: Surface[];
      failed: boolean;
    } | null>(null);
    // The same messages stay the same surface, also when the message around them is sent again.
    const key = useMemo(() => JSON.stringify(messages), [messages]);
    const media = useMemo(() => ({ allowed, labels }), [labels]);

    useEffect(() => {
      const root = host.current?.getRootNode();
      if (root) injectBasicCatalogStyles(root as ShadowRoot | Document);
      const ask = (url: unknown) => {
        // A surface may ask only while the user is acting on it, and only for a web address.
        if (navigator.userActivation && !navigator.userActivation.isActive)
          return;
        try {
          const parsed = new URL(String(url));
          if (parsed.protocol === "https:" || parsed.protocol === "http:")
            setLink(parsed.href);
        } catch {}
      };
      const processor: Processor = new MessageProcessor(
        [safeCatalog(ask), ...extra],
        (action) => {
          if (!live.current.interactive) return;
          live.current.onAction({
            version: "1.0",
            action: {
              name: action.name,
              surfaceId: action.surfaceId,
              sourceComponentId: action.sourceComponentId,
              timestamp: action.timestamp,
              context: action.context ?? {},
              ...(typeof action.userMessage === "string"
                ? { userMessage: action.userMessage }
                : {}),
            },
          });
        },
      );
      let failed = false;
      try {
        failed =
          processor.processMessagesWithErrors(JSON.parse(key)).length > 0;
      } catch {
        failed = true;
      }
      const surfaces = [...processor.getSurfaces().values()] as Surface[];
      setDrawn({ surfaces, failed: failed && surfaces.length === 0 });
      setLink(null);
      return () => processor.dispose();
    }, [key]);

    return (
      <div ref={host} data-testid="a2ui-surfaces" aria-busy={!interactive}>
        <MediaContext.Provider value={media}>
          <MarkdownComponentContext.Provider value={Text}>
            {drawn?.surfaces.map((surface) => (
              <A2uiSurface key={surface.id} surface={surface} />
            ))}
          </MarkdownComponentContext.Provider>
        </MediaContext.Provider>
        {drawn?.failed && (
          <p className="pi-note" data-testid="a2ui-failed">
            {labels.failed}
          </p>
        )}
        {link && (
          <div className="pi-generated-ask" data-testid="a2ui-link">
            <span>{labels.openLink(link)}</span>
            <a
              className="pi-button"
              href={link}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="a2ui-link-open"
              onClick={() => setLink(null)}
            >
              {labels.open}
            </a>
            <button
              type="button"
              className="pi-button"
              data-quiet=""
              data-testid="a2ui-link-cancel"
              onClick={() => setLink(null)}
            >
              {labels.cancel}
            </button>
          </div>
        )}
      </div>
    );
  }

  return {
    capabilities: {
      supportedCatalogIds: [
        (basicCatalog as AnyCatalog).id as string,
        ...extra.map((catalog: { id: string }) => catalog.id),
      ],
    },
    Part,
  };
}
