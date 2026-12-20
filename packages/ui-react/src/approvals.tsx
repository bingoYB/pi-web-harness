import type { Approval } from "@pi-web-harness/protocol";
import { type ComponentType, useEffect, useRef, useState } from "react";
import { useText } from "./i18n.js";
import { Own } from "./own.js";
import type { ApprovalProps } from "./renderers.js";

export interface ApprovalsProps {
  /** The tool calls that wait for the user: `run.approvals` of the session. */
  approvals: readonly Approval[];
  /** `remember` is true when the user allowed the tool for the rest of the chat. */
  onDecide(
    approval: Approval,
    decision: "allow" | "deny",
    remember: boolean,
  ): void;
  /**
   * Draws each question in place of the default prompt. It is given an
   * answer that does nothing until the prompt may be answered.
   */
  renderer?: ComponentType<ApprovalProps>;
}

/** How long a question is shown before its buttons work, so a click meant for something else cannot answer it. */
const ARM_AFTER = 400;

const shown = (args: unknown) => {
  try {
    return JSON.stringify(args, null, 2) ?? "";
  } catch {
    return String(args);
  }
};

/** The time of day the host answers no by itself, to the second. */
const timeOf = (at: number) =>
  new Date(at).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

/**
 * One question and its answer. The answer does nothing before the question
 * has been on screen for a moment, or after it was given once, whoever draws
 * the buttons.
 */
function useAnswer(
  approval: Approval,
  onDecide: ApprovalsProps["onDecide"],
): Omit<ApprovalProps, "approval"> {
  const [armed, setArmed] = useState(false);
  const [answered, setAnswered] = useState(false);
  // Also read by an answer from an earlier draw, as a renderer may keep one.
  const state = useRef({ armed: false, answered: false });
  useEffect(() => {
    const timer = setTimeout(() => {
      state.current.armed = true;
      setArmed(true);
    }, ARM_AFTER);
    return () => clearTimeout(timer);
  }, []);
  return {
    armed: armed && !answered,
    decide(decision, remember = false) {
      if (!state.current.armed || state.current.answered) return;
      state.current.answered = true;
      setAnswered(true);
      // A prompt that offers no answer for the chat sends none.
      onDecide(
        approval,
        decision,
        remember && decision === "allow" && approval.remember !== false,
      );
    },
  };
}

function Question({ approval, armed, decide }: ApprovalProps) {
  const t = useText();
  const args = shown(approval.args);
  const hasArgs = Boolean(args) && args !== "{}";
  // With the host's own words about the call, the arguments are one click
  // away. Without them, the arguments are all there is to read.
  const described = Boolean(approval.target || approval.description);
  // The arguments are model output: text, never markup.
  const argumentText = (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a block that scrolls has to be reachable by keyboard
    <pre tabIndex={0} data-testid="approval-arguments">
      {args}
    </pre>
  );
  return (
    <fieldset
      className="pi-approval"
      part="approval"
      data-testid="approval"
      data-tool={approval.tool}
      data-destructive={approval.destructive ? "" : undefined}
    >
      <legend>
        {approval.title
          ? t("approval.titled", { title: approval.title })
          : t("approval.question", { tool: approval.tool })}
      </legend>
      {/* The host's words may quote the model, so they are text too. */}
      {approval.title && (
        <code className="pi-approval-tool" data-testid="approval-tool">
          {approval.tool}
        </code>
      )}
      {approval.target && (
        <p className="pi-approval-target" data-testid="approval-target">
          {approval.target}
        </p>
      )}
      {approval.description && (
        <p
          className="pi-approval-description"
          data-testid="approval-description"
        >
          {approval.description}
        </p>
      )}
      {hasArgs &&
        (described ? (
          <details className="pi-approval-arguments">
            <summary>{t("tool.arguments")}</summary>
            {argumentText}
          </details>
        ) : (
          argumentText
        ))}
      {approval.expiresAt !== undefined && (
        <p className="pi-approval-expires" data-testid="approval-expires">
          {t("approval.expires", { time: timeOf(approval.expiresAt) })}
        </p>
      )}
      <div className="pi-approval-actions">
        <button
          type="button"
          className="pi-button"
          data-danger={approval.destructive ? "" : undefined}
          data-testid="approval-allow"
          disabled={!armed}
          onClick={() => decide("allow")}
        >
          {t("approval.allow")}
        </button>
        {approval.remember !== false && (
          <button
            type="button"
            className="pi-button"
            data-quiet=""
            data-testid="approval-always"
            disabled={!armed}
            onClick={() => decide("allow", true)}
          >
            {t("approval.always")}
          </button>
        )}
        <button
          type="button"
          className="pi-button"
          data-quiet=""
          data-testid="approval-deny"
          disabled={!armed}
          onClick={() => decide("deny")}
        >
          {t("approval.deny")}
        </button>
      </div>
    </fieldset>
  );
}

function Asked({
  approval,
  onDecide,
  renderer: Renderer,
}: {
  approval: Approval;
  onDecide: ApprovalsProps["onDecide"];
  renderer?: ComponentType<ApprovalProps>;
}) {
  const answer = useAnswer(approval, onDecide);
  if (!Renderer) return <Question approval={approval} {...answer} />;
  return (
    <div
      className="pi-approval-custom"
      part="approval"
      data-testid="approval"
      data-tool={approval.tool}
    >
      <Own>
        <Renderer approval={approval} {...answer} />
      </Own>
    </div>
  );
}

/**
 * The questions a run asks before it uses a tool. Nothing is focused when one
 * appears, so that typing cannot answer it. It is announced instead.
 */
export function Approvals({ approvals, onDecide, renderer }: ApprovalsProps) {
  const t = useText();
  return (
    <section
      className="pi-approvals"
      aria-label={t("approval.label")}
      aria-live="polite"
      hidden={approvals.length === 0}
    >
      {approvals.map((approval) => (
        <Asked
          key={approval.id}
          approval={approval}
          onDecide={onDecide}
          renderer={renderer}
        />
      ))}
    </section>
  );
}
