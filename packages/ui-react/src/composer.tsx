import type {
  ImageInput,
  ModelInfo,
  ModelRef,
  ThinkingLevel,
} from "@pi-web-harness/protocol";
import { type FormEvent, type RefObject, useLayoutEffect, useRef } from "react";
import { useText } from "./i18n.js";
import { CloseIcon, ImageIcon, SendIcon, StopIcon } from "./icons.js";
import { modelKey } from "./use-models.js";

/**
 * An image the user chose and has not sent yet. `url` shows it: a `data:`
 * address, which a Content Security Policy with `img-src data:` allows.
 */
export interface DraftImage extends ImageInput {
  url: string;
}

/** The kinds of image a run takes. */
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** A reasoning level the composer offers, or "" to leave it to the host. */
type ThinkingChoice =
  | ""
  | Extract<ThinkingLevel, "off" | "low" | "medium" | "high">;
/** The levels most models have. pi lowers a higher one, so offering it would promise nothing. */
const THINKING_CHOICES: readonly ThinkingChoice[] = [
  "",
  "off",
  "low",
  "medium",
  "high",
];

/** Read a file the user chose. Undefined for anything that is not one of the images a run takes. */
export async function readImage(file: File): Promise<DraftImage | undefined> {
  if (!IMAGE_TYPES.includes(file.type)) return undefined;
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return {
    mediaType: file.type as ImageInput["mediaType"],
    // A data URL is "data:<type>;base64,<content>".
    data: url.replace(/^[^,]*,/, ""),
    ...(file.name ? { name: file.name } : {}),
    url,
  };
}

export interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  /** Called with the trimmed text when the user sends. */
  onSend: () => void;
  onCancel: () => void;
  /** Nothing can be sent right now. */
  disabled: boolean;
  /** A run is going. It can be stopped, and unless `disabled`, be given more input. */
  running: boolean;
  /** The images that go with the message. */
  images?: readonly DraftImage[];
  /** Called with the new list when the user adds or removes one. Without it there is no button to attach. */
  onImages?: (images: DraftImage[]) => void;
  /** The models to offer. An empty list hides the picker. */
  models: ModelInfo[];
  defaultModel: ModelRef | null;
  /** The chosen model as `modelKey` gives it, or "" for the default. */
  model: string;
  onModel: (key: string) => void;
  /** The reasoning level the user picked, or "" for the host's default. */
  thinking?: ThinkingChoice;
  /** Called when the user picks another level. Without it there is no reasoning control. */
  onThinking?: (level: ThinkingChoice) => void;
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
  images = [],
  onImages,
  models,
  defaultModel,
  model,
  onModel,
  thinking = "",
  onThinking,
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
  const file = useRef<HTMLInputElement>(null);
  const latest = useRef(images);
  latest.current = images;
  const blocked = disabled || !value.trim();
  async function attach(files: File[]) {
    const read = await Promise.all(
      files.map((one) => readImage(one).catch(() => undefined)),
    );
    onImages?.([...latest.current, ...read.filter((one) => !!one)]);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!blocked) onSend();
  }
  return (
    <form className="pi-composer" part="composer" onSubmit={submit}>
      <div className="pi-composer-box">
        {images.length > 0 && (
          <ul className="pi-attachments" aria-label={t("composer.attached")}>
            {images.map((image, at) => {
              const name = image.name ?? t("image.alt");
              return (
                <li
                  // biome-ignore lint/suspicious/noArrayIndexKey: images have no identity but their place
                  key={at}
                  data-testid="attached"
                >
                  <img src={image.url} alt={name} />
                  <button
                    type="button"
                    className="pi-icon"
                    aria-label={t("composer.removeImage", { name })}
                    title={t("composer.removeImage", { name })}
                    onClick={() =>
                      onImages?.(images.filter((one) => one !== image))
                    }
                  >
                    <CloseIcon />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <textarea
          ref={inputRef}
          data-testid="prompt"
          aria-label={t("composer.label")}
          placeholder={t(
            running && !disabled
              ? "composer.placeholderRunning"
              : "composer.placeholder",
          )}
          rows={1}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onPaste={(event) => {
            const pasted = [...event.clipboardData.files].filter((one) =>
              IMAGE_TYPES.includes(one.type),
            );
            if (!onImages || !pasted.length) return;
            event.preventDefault();
            void attach(pasted);
          }}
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
          {onThinking && (
            <label data-control="thinking">
              <span className="pi-sr">{t("composer.thinking")}</span>
              <select
                data-testid="thinking"
                disabled={running}
                value={thinking}
                onChange={(event) =>
                  onThinking(event.target.value as ThinkingChoice)
                }
              >
                {THINKING_CHOICES.map((level) => (
                  <option key={level} value={level}>
                    {t(`thinking.${level || "default"}`)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {onImages && (
            <>
              <input
                ref={file}
                type="file"
                accept={IMAGE_TYPES.join(",")}
                multiple
                hidden
                data-testid="attach-input"
                onChange={(event) => {
                  const chosen = [...(event.target.files ?? [])];
                  // The same file can be chosen again after it was removed.
                  event.target.value = "";
                  void attach(chosen);
                }}
              />
              <button
                type="button"
                className="pi-icon"
                data-testid="attach"
                aria-label={t("composer.attach")}
                title={t("composer.attach")}
                onClick={() => file.current?.click()}
              >
                <ImageIcon />
              </button>
            </>
          )}
          {running && (
            <button
              type="button"
              className="pi-button pi-send"
              data-quiet=""
              data-testid="cancel"
              title={t("composer.stop")}
              onClick={onCancel}
            >
              <StopIcon />
              <span className="pi-sr">{t("composer.stop")}</span>
            </button>
          )}
          {(!running || !disabled) && (
            <button
              type="submit"
              className="pi-button pi-send"
              data-testid="send"
              title={t("composer.send")}
              disabled={blocked}
            >
              <SendIcon />
              <span className="pi-sr">{t("composer.send")}</span>
            </button>
          )}
        </div>
      </div>
    </form>
  );
}
