import type { Approval } from "@pi-web/protocol";
import { useEffect, useState } from "react";
import { useText } from "./i18n.js";

export interface ApprovalsProps {
  /** The tool calls that wait for the user: `run.approvals` of the session. */
  approvals: readonly Approval[];
  /** `remember` is true when the user allowed the tool for the rest of the chat. */
  onDecide(
    approval: Approval,
    decision: "allow" | "deny",
    remember: boolean,
  ): void;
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

function Question({
  approval,
  onDecide,
}: {
  approval: Approval;
  onDecide: ApprovalsProps["onDecide"];
}) {
  const t = useText();
  const [armed, setArmed] = useState(false);
  const [answered, setAnswered] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), ARM_AFTER);
    return () => clearTimeout(timer);
  }, []);
  const decide = (decision: "allow" | "deny", remember = false) => {
    setAnswered(true);
    onDecide(approval, decision, remember);
  };
  const off = !armed || answered;
  const args = shown(approval.args);
  return (
    <fieldset
      className="pi-approval"
      part="approval"
      data-testid="approval"
      data-tool={approval.tool}
    >
      <legend>{t("approval.question", { tool: approval.tool })}</legend>
      {/* The arguments are model output: text, never markup. */}
      {args && args !== "{}" && (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a block that scrolls has to be reachable by keyboard
        <pre tabIndex={0} data-testid="approval-arguments">
          {args}
        </pre>
      )}
      <div className="pi-approval-actions">
        <button
          type="button"
          className="pi-button"
          data-testid="approval-allow"
          disabled={off}
          onClick={() => decide("allow")}
        >
          {t("approval.allow")}
        </button>
        <button
          type="button"
          className="pi-button"
          data-quiet=""
          data-testid="approval-always"
          disabled={off}
          onClick={() => decide("allow", true)}
        >
          {t("approval.always")}
        </button>
        <button
          type="button"
          className="pi-button"
          data-quiet=""
          data-testid="approval-deny"
          disabled={off}
          onClick={() => decide("deny")}
        >
          {t("approval.deny")}
        </button>
      </div>
    </fieldset>
  );
}

/**
 * The questions a run asks before it uses a tool. Nothing is focused when one
 * appears, so that typing cannot answer it. It is announced instead.
 */
export function Approvals({ approvals, onDecide }: ApprovalsProps) {
  const t = useText();
  return (
    <section
      className="pi-approvals"
      aria-label={t("approval.label")}
      aria-live="polite"
      hidden={approvals.length === 0}
    >
      {approvals.map((approval) => (
        <Question key={approval.id} approval={approval} onDecide={onDecide} />
      ))}
    </section>
  );
}
