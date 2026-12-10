import type { ModelInfo, ModelRef } from "@pi-web/protocol";
import { type FormEvent, type RefObject, useLayoutEffect } from "react";
import { useText } from "./i18n.js";
import { SendIcon, StopIcon } from "./icons.js";
import { modelKey } from "./use-models.js";

export interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  /** Called with the trimmed text when the user sends. */
  onSend: () => void;
  onCancel: () => void;
  /** Nothing can be sent right now. */
  disabled: boolean;
  running: boolean;
  /** The models to offer. An empty list hides the picker. */
  models: ModelInfo[];
  defaultModel: ModelRef | null;
  /** The chosen model as `modelKey` gives it, or "" for the default. */
  model: string;
  onModel: (key: string) => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}

/** Where the user writes: the message, the model for it, and send or stop. */
export function Composer({
  value,
  onChange,
  onSend,
  onCancel,
  disabled,
  running,
  models,
  defaultModel,
  model,
  onModel,
  inputRef,
}: ComposerProps) {
  const t = useText();
  // The field grows with what is written, up to the height the stylesheet allows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `value` is the trigger
  useLayoutEffect(() => {
    const field = inputRef.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight + 2}px`;
  }, [inputRef, value]);
  const blocked = disabled || !value.trim();
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!blocked) onSend();
  }
  return (
    <form className="pi-composer" part="composer" onSubmit={submit}>
      <textarea
        ref={inputRef}
        data-testid="prompt"
        aria-label={t("composer.label")}
        placeholder={t("composer.placeholder")}
        rows={1}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // Enter sends. Shift+Enter, and Enter that confirms an input method's choice, do not.
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          )
            submit(event);
        }}
      />
      <div className="pi-composer-row">
        {models.length > 0 ? (
          <label>
            <span className="pi-sr">{t("composer.model")}</span>
            <select
              data-testid="model"
              disabled={running}
              value={model}
              onChange={(event) => onModel(event.target.value)}
            >
              <option value="">
                {defaultModel
                  ? t("composer.defaultModelNamed", {
                      model: `${defaultModel.providerId} / ${defaultModel.modelId}`,
                    })
                  : t("composer.defaultModel")}
              </option>
              {models.map((item) => {
                const key = modelKey({
                  providerId: item.providerId,
                  modelId: item.id,
                });
                return (
                  <option key={key} value={key}>
                    {item.providerId} / {item.name}
                  </option>
                );
              })}
            </select>
          </label>
        ) : (
          <span className="pi-spacer" />
        )}
        {running ? (
          <button
            type="button"
            className="pi-button"
            data-quiet=""
            data-testid="cancel"
            onClick={onCancel}
          >
            <StopIcon />
            {t("composer.stop")}
          </button>
        ) : (
          <button
            type="submit"
            className="pi-button"
            data-testid="send"
            disabled={blocked}
          >
            <SendIcon />
            {t("composer.send")}
          </button>
        )}
      </div>
    </form>
  );
}
