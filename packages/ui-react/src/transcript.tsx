import type {
  Attachment,
  Message,
  Part,
  RunErrorCode,
  Session,
  Usage,
} from "@pi-web-harness/protocol";
import {
  Component,
  type ComponentType,
  createContext,
  lazy,
  memo,
  type ReactNode,
  Suspense,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { en, type Translate, useText } from "./i18n.js";
import { DownIcon } from "./icons.js";
import { Own } from "./own.js";
import type {
  A2uiLabels,
  A2uiRenderer,
  PartRenderers,
  ToolProps,
  ToolResultPart,
} from "./renderers.js";
import { type Answer, type AnswerSlotProps, answersOf } from "./slots.js";
import { useStickToBottom } from "./use-stick-to-bottom.js";

/**
 * A run's error code, if this build has a label for it. A newer host may
 * fail a run with a code this build does not know, which gets the general one.
 */
function knownRunError(code: string): RunErrorCode {
  return code !== "interrupted" && Object.hasOwn(en, `error.${code}`)
    ? (code as RunErrorCode)
    : "RUN_FAILED";
}

// Formatting is needed only once an answer arrives, so it loads on its own.
const Markdown = lazy(() => import("./markdown-view.js"));

/** How many messages are drawn at first. Earlier ones are a click away. */
const WINDOW = 60;
const NO_ORIGINS: readonly string[] = [];
const NO_WAITING: ReadonlySet<string> = new Set();
const NO_SEND = async () => false;

/** Providers count cached input apart. To a reader it is all input. */
export function usageText(t: Translate, usage: Usage) {
  const input = usage.input + usage.cacheRead + usage.cacheWrite;
  return usage.cacheRead
    ? t("usage.tokensCached", {
        input,
        cached: usage.cacheRead,
        output: usage.output,
      })
    : t("usage.tokens", { input, output: usage.output });
}

/** Arguments are model output. They are shown as text and never interpreted. */
function argumentsText(args: unknown) {
  try {
    return JSON.stringify(args, null, 2) ?? "";
  } catch {
    return String(args);
  }
}

function ResultView({ result }: { result: ToolResultPart }) {
  const t = useText();
  return (
    <div data-part="tool-result" data-error={result.isError}>
      <span className="pi-tool-label">{t("tool.result")}</span>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a block that scrolls has to be reachable by keyboard */}
      <pre tabIndex={0}>{result.text}</pre>
    </div>
  );
}

/** A tool call and its result, folded. Both are untrusted and stay plain text. */
function ToolCard({ call, result, waiting }: ToolProps) {
  const t = useText();
  return (
    <details>
      <summary>
        {/* The label may come from an MCP server. The name stays at hand for whoever needs it. */}
        <span
          className="pi-tool-name"
          title={call.label ? call.name : undefined}
        >
          {call.label ?? call.name}
        </span>
        <span className="pi-tool-status">
          {waiting ? t("tool.waiting") : t(`tool.${call.status}`)}
        </span>
      </summary>
      <span className="pi-tool-label">{t("tool.arguments")}</span>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a block that scrolls has to be reachable by keyboard */}
      <pre tabIndex={0}>{argumentsText(call.args)}</pre>
      {result && <ResultView result={result} />}
    </details>
  );
}

/** Generated interface is someone else's code drawing model output. A fault in it stays in its frame. */
class Guard extends Component<
  { fallback: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <p className="pi-note" data-testid="a2ui-failed">
        {this.props.fallback}
      </p>
    ) : (
      this.props.children
    );
  }
}

/** What the transcript needs to draw generated interface and pass on what the user does in it. */
interface Generated {
  renderer: A2uiRenderer;
  labels: A2uiLabels;
  interactive: boolean;
  onAction(message: unknown): void;
}

/** Reads the content of an attached image. Null where nothing can. */
const AttachmentContext = createContext<TranscriptProps["attachment"] | null>(
  null,
);

/** An image the user attached. Its content is asked for when it is first drawn. */
function AttachedImage({ part }: { part: Extract<Part, { type: "image" }> }) {
  const t = useText();
  const load = useContext(AttachmentContext);
  const [state, setState] = useState<{ url?: string; failed?: boolean }>({});
  useEffect(() => {
    if (!load) return;
    let active = true;
    load(part.attachmentId).then(
      (file) => {
        // One of four image types, checked on arrival, none of which can run
        // script. A `data:` address is what a strict policy for images allows.
        if (active)
          setState({ url: `data:${file.mediaType};base64,${file.data}` });
      },
      () => {
        if (active) setState({ failed: true });
      },
    );
    return () => {
      active = false;
    };
  }, [load, part.attachmentId]);
  const name = part.name ?? t("image.alt");
  if (!load || state.failed)
    return (
      <p className="pi-note" data-part="image-unavailable">
        {t("image.failed")}
      </p>
    );
  return state.url ? (
    <img className="pi-image" data-part="image" src={state.url} alt={name} />
  ) : (
    <span
      className="pi-image"
      data-part="image"
      data-loading=""
      role="img"
      aria-label={name}
    />
  );
}

interface MessageProps {
  message: Message;
  /** The result of each tool call in the message, by position among its tool calls. */
  results: (ToolResultPart | undefined)[];
  /** Ids of tool calls that are drawn with their call, so their result is not drawn twice. */
  paired: ReadonlySet<string>;
  /** Ids of tool calls that wait for the user's answer to an approval prompt. */
  waiting: ReadonlySet<string>;
  renderers: PartRenderers;
  allowedOrigins: readonly string[];
  generated?: Generated;
  /** Set when the message is an answer, for what the application draws below it. */
  answer?: Answer;
  afterAnswer?: ComponentType<AnswerSlotProps>;
  send: (text: string) => Promise<boolean>;
}

// A message that did not change keeps its identity, so only the one being written is drawn again.
const MessageView = memo(
  function MessageView({
    message,
    results,
    paired,
    waiting,
    renderers,
    allowedOrigins,
    generated,
    answer,
    afterAnswer: AfterAnswer,
    send,
  }: MessageProps) {
    const t = useText();
    let call = 0;
    const parts = message.parts.map((part, i) => {
      // Parts are only ever appended to or replaced in place, so the position is the identity.
      const key = i;
      switch (part.type) {
        case "text": {
          if (message.role === "user" || !part.text)
            return (
              <p key={key} className="pi-text">
                {part.text}
              </p>
            );
          const Custom = renderers.text;
          if (Custom)
            return (
              <Own key={key}>
                <Custom part={part} message={message} />
              </Own>
            );
          return (
            <Suspense
              key={key}
              fallback={<p className="pi-text">{part.text}</p>}
            >
              <Markdown text={part.text} allowedOrigins={allowedOrigins} />
            </Suspense>
          );
        }
        case "thinking": {
          const Custom = renderers.thinking;
          if (Custom)
            return (
              <Own key={key}>
                <Custom part={part} message={message} />
              </Own>
            );
          return (
            <details key={key} className="pi-details" data-part="thinking">
              <summary>{t("part.thinking")}</summary>
              <p className="pi-text">{part.text}</p>
            </details>
          );
        }
        case "tool-call": {
          const result = results[call++];
          const Custom = renderers.tools?.[part.name] ?? renderers.toolCall;
          // The host marks a call as started before it asks the user. Until
          // the answer, it has not run, whatever its status says.
          const asking =
            waiting.has(part.id) &&
            (part.status === "pending" || part.status === "running");
          return (
            <div
              key={key}
              className="pi-tool"
              data-part="tool-call"
              data-tool={part.name}
              data-status={part.status}
              data-waiting={asking ? "" : undefined}
            >
              {Custom ? (
                <Own>
                  <Custom
                    call={part}
                    result={result}
                    message={message}
                    waiting={asking}
                  />
                </Own>
              ) : (
                <ToolCard
                  call={part}
                  result={result}
                  message={message}
                  waiting={asking}
                />
              )}
            </div>
          );
        }
        case "tool-result":
          // A result whose call is on screen was drawn there.
          return paired.has(part.toolCallId) ? null : (
            <div key={key} className="pi-tool" data-tool={part.name}>
              <span className="pi-tool-name pi-tool-label">{part.name}</span>
              <ResultView result={part} />
            </div>
          );
        case "a2ui": {
          // Without a renderer the part cannot be drawn. The reader is told that something is missing.
          if (!generated)
            return (
              <p key={key} className="pi-note" data-part="a2ui-unavailable">
                {t("a2ui.unavailable")}
              </p>
            );
          const { renderer, labels, interactive, onAction } = generated;
          return (
            <section
              key={key}
              className="pi-generated"
              data-part="a2ui"
              aria-label={t("a2ui.generated")}
            >
              <span className="pi-generated-label">{t("a2ui.generated")}</span>
              <Guard fallback={labels.failed}>
                <renderer.Part
                  messages={part.messages}
                  interactive={interactive}
                  onAction={onAction}
                  labels={labels}
                />
              </Guard>
            </section>
          );
        }
        case "image":
          return <AttachedImage key={key} part={part} />;
        case "compaction":
          // The summary is model output: text, never markup.
          return (
            <details key={key} className="pi-compaction" data-part="compaction">
              <summary>{t("compaction.label")}</summary>
              <p className="pi-text">{part.summary || t("compaction.none")}</p>
            </details>
          );
        default:
          return null;
      }
    });
    if (parts.every((part) => part === null)) return null;
    // A mark in the conversation is nobody's message.
    const note = message.parts.every((part) => part.type === "compaction");
    return (
      <article
        className="pi-message"
        data-role={note ? "note" : message.role}
        data-message-id={message.id}
      >
        {!note && <span className="pi-sr">{t(`role.${message.role}`)}</span>}
        {parts}
        {answer && AfterAnswer && (
          <div className="pi-after-answer" data-slot="after-answer">
            <Own>
              <AfterAnswer {...answer} send={send} />
            </Own>
          </div>
        )}
        {message.usage && (
          <small className="pi-meta" data-testid="usage">
            {t("usage.message", { usage: usageText(t, message.usage) })}
          </small>
        )}
      </article>
    );
  },
  (before, after) =>
    before.message === after.message &&
    before.paired === after.paired &&
    before.waiting === after.waiting &&
    before.renderers === after.renderers &&
    before.allowedOrigins === after.allowedOrigins &&
    before.generated === after.generated &&
    before.afterAnswer === after.afterAnswer &&
    before.send === after.send &&
    before.answer === after.answer &&
    before.results.length === after.results.length &&
    before.results.every((result, i) => result === after.results[i]),
);

const NO_RENDERERS: PartRenderers = {};

export interface TranscriptProps {
  session: Session | null;
  /** Shown above the messages: an error of the surrounding chat. */
  error?: string;
  renderers?: PartRenderers;
  /** Origins that images in a reply may be loaded from. */
  allowedOrigins?: readonly string[];
  /** Draws generated interface. Without it such parts are left out. */
  a2ui?: A2uiRenderer;
  /** Whether generated interface may start a run now. */
  interactive?: boolean;
  /** The user pressed something in generated interface. */
  onAction?: (message: unknown) => void;
  /**
   * Reads the content of an image a message names: `(id) =>
   * client.attachments.get(session.id, id)`. Without it such an image is
   * shown as missing.
   */
  attachment?: (attachmentId: string) => Promise<Attachment>;
  /** Shown in an empty conversation, in place of the note that invites a first message. */
  empty?: ReactNode;
  /** Drawn below each answer once its run has ended. */
  afterAnswer?: ComponentType<AnswerSlotProps>;
  /** What `afterAnswer` is given to send a message as the user. */
  send?: (text: string) => Promise<boolean>;
}

/**
 * The messages of a session. It follows new output until the reader scrolls
 * away, pairs every tool call with its result, and draws the latest messages
 * first: earlier ones are added on request, so a long session opens quickly.
 */
export function Transcript({
  session,
  error,
  renderers = NO_RENDERERS,
  allowedOrigins = NO_ORIGINS,
  a2ui,
  interactive = false,
  onAction,
  attachment,
  empty,
  afterAnswer,
  send = NO_SEND,
}: TranscriptProps) {
  const t = useText();
  const act = useRef(onAction);
  act.current = onAction;
  const generated = useMemo<Generated | undefined>(
    () =>
      a2ui && {
        renderer: a2ui,
        interactive,
        onAction: (message) => act.current?.(message),
        labels: {
          failed: t("a2ui.failed"),
          blocked: (host) => t("a2ui.blocked", { host }),
          openLink: (url) => t("a2ui.link", { url }),
          open: t("a2ui.open"),
          cancel: t("action.cancel"),
        },
      },
    [a2ui, interactive, t],
  );
  const scroller = useRef<HTMLElement>(null);
  const [shown, setShown] = useState(WINDOW);
  // Distance from the end before earlier messages were added, to keep the reader's place.
  const anchor = useRef<number | null>(null);
  const id = session?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `id` is the trigger
  useLayoutEffect(() => setShown(WINDOW), [id]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `shown` is the trigger
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && anchor.current !== null)
      element.scrollTop = element.scrollHeight - anchor.current;
    anchor.current = null;
  }, [shown]);
  const { atEnd, resume } = useStickToBottom(scroller, session);

  const all = session?.messages ?? [];
  const hidden = Math.max(0, all.length - shown);
  const messages = hidden ? all.slice(hidden) : all;
  // The set changes only when a tool call or a result is added, not with every word.
  const signature = messages
    .map((message) =>
      message.role === "user"
        ? ""
        : message.parts
            .map((part) =>
              part.type === "tool-call"
                ? `c${part.id}`
                : part.type === "tool-result"
                  ? `r${part.toolCallId}`
                  : "",
            )
            .join(""),
    )
    .join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `signature` stands for the parts that matter
  const paired = useMemo(() => {
    const calls = new Set<string>();
    for (const message of messages)
      for (const part of message.parts)
        if (part.type === "tool-call") calls.add(part.id);
    return calls;
  }, [signature]);
  const resultOf = new Map<string, ToolResultPart>();
  for (const message of messages)
    for (const part of message.parts)
      if (part.type === "tool-result") resultOf.set(part.toolCallId, part);

  const run = session?.run;
  // The calls the approval prompt asks about. The set changes only when a
  // question is asked or answered.
  const asked = JSON.stringify(
    run?.approvals?.map((approval) => approval.toolCallId) ?? [],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `asked` stands for the approvals that matter
  const waiting = useMemo(
    () =>
      run?.approvals?.length
        ? new Set(run.approvals.map((approval) => approval.toolCallId))
        : NO_WAITING,
    [asked],
  );
  // Where each answer ends, for what the application draws below it. An
  // answer that did not change keeps its identity, as messages do.
  const kept = useRef<Map<string, Answer> | undefined>(undefined);
  const answers = afterAnswer
    ? answersOf(
        all,
        run?.status === "running" ? run.id : undefined,
        kept.current,
      )
    : undefined;
  kept.current = answers;
  return (
    <div className="pi-main-body">
      <section
        ref={scroller}
        className="pi-transcript"
        part="transcript"
        aria-label={t("chat.transcript")}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls has to be reachable by keyboard
        tabIndex={0}
      >
        {hidden > 0 && (
          <button
            type="button"
            className="pi-button pi-earlier"
            data-quiet=""
            data-testid="earlier"
            onClick={() => {
              const element = scroller.current;
              if (element)
                anchor.current = element.scrollHeight - element.scrollTop;
              setShown((count) => count + WINDOW);
            }}
          >
            {t("chat.earlier", { count: Math.min(hidden, WINDOW) })}
          </button>
        )}
        {((session && all.length === 0) || (!session && !error)) &&
          (empty ?? <p className="pi-note">{t("chat.empty")}</p>)}
        <AttachmentContext.Provider value={attachment ?? null}>
          {messages.map((message) => (
            <MessageView
              key={message.id}
              message={message}
              results={message.parts.flatMap((part) =>
                part.type === "tool-call" ? [resultOf.get(part.id)] : [],
              )}
              paired={paired}
              // Only a message with a call that is asked about is drawn again.
              waiting={
                message.parts.some(
                  (part) => part.type === "tool-call" && waiting.has(part.id),
                )
                  ? waiting
                  : NO_WAITING
              }
              renderers={renderers}
              allowedOrigins={allowedOrigins}
              generated={generated}
              answer={answers?.get(message.id)}
              afterAnswer={afterAnswer}
              send={send}
            />
          ))}
        </AttachmentContext.Provider>
        {run?.status === "interrupted" && (
          <p className="pi-alert" role="alert">
            {t("error.interrupted")}
          </p>
        )}
        {run?.error && (
          <p className="pi-alert" role="alert" data-testid="run-error">
            {t(`error.${knownRunError(run.error.code)}`)}
            <small>{run.error.message}</small>
          </p>
        )}
        {error && (
          <p className="pi-alert" role="alert" data-testid="chat-error">
            {error}
          </p>
        )}
        {run?.usage && run.status !== "running" && (
          <small className="pi-meta" data-testid="run-usage">
            {t("usage.run", { usage: usageText(t, run.usage) })}
          </small>
        )}
      </section>
      {!atEnd && (
        <button
          type="button"
          className="pi-jump"
          aria-label={t("chat.jumpToLatest")}
          title={t("chat.jumpToLatest")}
          onClick={(event) => {
            // The button goes away: a keyboard on it stays in the transcript.
            if (event.currentTarget.matches(":focus"))
              scroller.current?.focus({ preventScroll: true });
            resume();
          }}
        >
          <DownIcon />
        </button>
      )}
    </div>
  );
}
