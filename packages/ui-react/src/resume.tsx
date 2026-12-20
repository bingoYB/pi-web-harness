import type { Run } from "@pi-web-harness/protocol";
import { useState } from "react";
import { useText } from "./i18n.js";

export interface ResumeRunProps {
  /** The run of the session. Nothing is shown unless it was interrupted. */
  run: Run | null | undefined;
  /** A request is on its way. */
  disabled?: boolean;
  /** For each tool call whose outcome is unknown, what the user decided. */
  onResume(decisions: Record<string, "retry" | "fail">): void;
}

/**
 * The offer to go on after an interrupted run. A tool call that was running
 * when the run stopped may or may not have taken effect, and only the user can
 * say what to do about it: nothing goes on before every one has an answer, and
 * none is chosen for them.
 */
export function ResumeRun({ run, disabled = false, onResume }: ResumeRunProps) {
  const t = useText();
  const [chosen, setChosen] = useState<Record<string, "retry" | "fail">>({});
  if (run?.status !== "interrupted") return null;
  const unknown = (run.tools ?? []).filter((call) => call.status === "unknown");
  const ready = unknown.every((call) => chosen[call.id]);
  const choice = (id: string, decision: "retry" | "fail") => (
    <label>
      <input
        type="radio"
        name={`pi-resume-${id}`}
        data-testid={`resume-${decision}`}
        checked={chosen[id] === decision}
        onChange={() => setChosen({ ...chosen, [id]: decision })}
      />
      {t(`resume.${decision}`)}
    </label>
  );
  return (
    <section className="pi-approvals" aria-label={t("resume.label")}>
      <fieldset className="pi-approval" part="resume" data-testid="resume">
        <legend>{t("resume.question")}</legend>
        {unknown.map((call) => (
          <div key={call.id} className="pi-resume-call" data-tool={call.name}>
            <p className="pi-text">
              {t("resume.unknown", { tool: call.name })}
            </p>
            {choice(call.id, "retry")}
            {choice(call.id, "fail")}
          </div>
        ))}
        <div className="pi-approval-actions">
          <button
            type="button"
            className="pi-button"
            data-testid="resume-continue"
            disabled={disabled || !ready}
            onClick={() => onResume(chosen)}
          >
            {t("resume.continue")}
          </button>
        </div>
      </fieldset>
    </section>
  );
}
