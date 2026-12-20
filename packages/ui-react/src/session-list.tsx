import type { HarnessClient } from "@pi-web-harness/client";
import type { SessionSummary } from "@pi-web-harness/protocol";
import {
  type FormEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useText } from "./i18n.js";
import { EditIcon, PlusIcon, TrashIcon } from "./icons.js";
import { messageOf } from "./use-session.js";
import type { useSessions } from "./use-sessions.js";

export interface SessionListProps {
  client: HarnessClient;
  /** What `useSessions` returned. */
  list: ReturnType<typeof useSessions>;
  selected: string | null;
  onSelect: (sessionId: string) => void;
  onNew: () => void;
  /** Called after this list deleted a session. */
  onDeleted?: (sessionId: string) => void;
}

/**
 * The user's sessions: search by title, open, rename, delete, and a mark on
 * the ones that are running. Deleting asks once more, because it cannot be
 * undone.
 */
export function SessionList({
  client,
  list,
  selected,
  onSelect,
  onNew,
  onDeleted,
}: SessionListProps) {
  const t = useText();
  const { sessions, status, hasMore, loadMore } = list;
  const [query, setQuery] = useState("");
  // The session being renamed and its title so far.
  const [editing, setEditing] = useState<{ id: string; title: string } | null>(
    null,
  );
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState("");
  const items = useRef<HTMLUListElement>(null);
  const search = useRef<HTMLInputElement>(null);
  // Where the keyboard focus goes once the form or question on screen is gone.
  const restore = useRef<string | null>(null);
  useLayoutEffect(() => {
    const selector = restore.current;
    if (selector === null || editing || confirming) return;
    restore.current = null;
    const target =
      (selector && items.current?.querySelector<HTMLElement>(selector)) ||
      search.current;
    target?.focus();
  });
  const control = (id: string, testId: string) =>
    `[data-session-id="${CSS.escape(id)}"] [data-testid="${testId}"]`;
  const needle = query.trim().toLowerCase();
  // The host has no search, so a search reads the rest of the list first.
  useEffect(() => {
    if (needle && hasMore) void loadMore();
  }, [needle, hasMore, loadMore]);
  const found = needle
    ? sessions.filter((session) => session.title.toLowerCase().includes(needle))
    : sessions;
  const titleOf = (session: SessionSummary) =>
    session.title || t("sessions.untitled");

  async function act(work: () => Promise<void>) {
    setError("");
    try {
      await work();
    } catch (reason) {
      setError(messageOf(reason));
    }
  }
  function rename(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    void act(async () => {
      await client.sessions.rename(editing.id, editing.title);
      stopEditing();
    });
  }
  function stopEditing() {
    if (editing) restore.current = control(editing.id, "session-rename");
    setEditing(null);
  }
  function stopConfirming() {
    if (confirming) restore.current = control(confirming, "session-delete");
    setConfirming(null);
  }
  function remove(id: string) {
    void act(async () => {
      // The session's own buttons go with it, so the focus goes to the search field.
      restore.current = "";
      setConfirming(null);
      await client.sessions.delete(id);
      onDeleted?.(id);
    });
  }

  return (
    <>
      <div className="pi-sidebar-top">
        <input
          ref={search}
          className="pi-search"
          type="search"
          data-testid="session-search"
          aria-label={t("sessions.search")}
          placeholder={t("sessions.search")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button
          type="button"
          className="pi-icon"
          data-testid="session-new"
          aria-label={t("sessions.new")}
          title={t("sessions.new")}
          onClick={onNew}
        >
          <PlusIcon />
        </button>
      </div>
      {status === "ready" && found.length === 0 && (
        <p className="pi-note">
          {t(needle ? "sessions.noMatch" : "sessions.empty")}
        </p>
      )}
      {(error || list.error) && (
        <p className="pi-note" role="alert">
          {error || list.error}
        </p>
      )}
      <ul ref={items} className="pi-sessions" aria-label={t("sessions.title")}>
        {found.map((session) => {
          const title = titleOf(session);
          const running = session.run?.status === "running";
          if (editing?.id === session.id)
            return (
              <li key={session.id}>
                <form className="pi-session-edit" onSubmit={rename}>
                  <input
                    // biome-ignore lint/a11y/noAutofocus: the field replaces the button the user just pressed
                    autoFocus
                    data-testid="session-title"
                    aria-label={t("sessions.renameField")}
                    maxLength={200}
                    value={editing.title}
                    onChange={(event) =>
                      setEditing({ id: session.id, title: event.target.value })
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.stopPropagation();
                        stopEditing();
                      }
                    }}
                  />
                  <button
                    type="submit"
                    className="pi-button"
                    data-testid="session-rename-save"
                  >
                    {t("action.save")}
                  </button>
                  <button
                    type="button"
                    className="pi-button"
                    data-quiet=""
                    onClick={stopEditing}
                  >
                    {t("action.cancel")}
                  </button>
                </form>
              </li>
            );
          if (confirming === session.id)
            return (
              <li key={session.id}>
                <div
                  className="pi-session-edit"
                  role="alertdialog"
                  aria-label={t("sessions.confirmDelete")}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.stopPropagation();
                      stopConfirming();
                    }
                  }}
                >
                  <p>{t("sessions.confirmDelete")}</p>
                  <button
                    type="button"
                    className="pi-button"
                    data-danger=""
                    data-testid="session-delete-confirm"
                    onClick={() => remove(session.id)}
                  >
                    {t("action.delete")}
                  </button>
                  <button
                    type="button"
                    className="pi-button"
                    data-quiet=""
                    // The question replaces the button the user just pressed. The focus goes to the answer that loses nothing.
                    // biome-ignore lint/a11y/noAutofocus: see above
                    autoFocus
                    onClick={stopConfirming}
                  >
                    {t("action.cancel")}
                  </button>
                </div>
              </li>
            );
          return (
            <li
              key={session.id}
              data-testid="session-item"
              data-session-id={session.id}
              data-active={session.id === selected}
              data-running={running}
            >
              <button
                type="button"
                className="pi-session"
                aria-current={session.id === selected ? "true" : undefined}
                onClick={() => onSelect(session.id)}
              >
                <span>{title}</span>
                {running && (
                  <span
                    className="pi-dot"
                    role="img"
                    aria-label={t("sessions.running")}
                  />
                )}
              </button>
              <button
                type="button"
                className="pi-icon"
                data-testid="session-rename"
                aria-label={t("sessions.rename", { title })}
                title={t("sessions.rename", { title })}
                onClick={() => {
                  setConfirming(null);
                  setEditing({ id: session.id, title: session.title });
                }}
              >
                <EditIcon />
              </button>
              <button
                type="button"
                className="pi-icon"
                data-testid="session-delete"
                aria-label={t("sessions.delete", { title })}
                title={t("sessions.delete", { title })}
                // The host refuses to delete a session while it runs.
                disabled={running}
                onClick={() => {
                  setEditing(null);
                  setConfirming(session.id);
                }}
              >
                <TrashIcon />
              </button>
            </li>
          );
        })}
      </ul>
      {hasMore && !needle && (
        <button
          type="button"
          className="pi-button pi-more"
          data-quiet=""
          data-testid="session-more"
          onClick={() => void loadMore()}
        >
          {t("sessions.more")}
        </button>
      )}
    </>
  );
}
