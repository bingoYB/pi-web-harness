import { useSyncExternalStore } from "react";

// Small choices the site remembers: the theme, and whether the assistant's
// panel is open. Each is kept in this origin's localStorage.

export type Theme = "auto" | "light" | "dark";

function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // A private window may refuse. The choice then lasts for this page.
  }
}

function preference<T extends string>(key: string, fallback: () => T) {
  let value = (read(key) as T | null) ?? fallback();
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return {
    get: () => value,
    set(next: T) {
      value = next;
      write(key, next);
      for (const listener of listeners) listener();
    },
    use: () => useSyncExternalStore(subscribe, () => value),
  };
}

const themes: Theme[] = ["auto", "light", "dark"];
export const theme = preference<Theme>("pi-toolbox:theme", () => "auto");
if (!themes.includes(theme.get())) theme.set("auto");

/** The site's colours follow `data-theme` on the root element. */
export function applyTheme(value: Theme) {
  document.documentElement.dataset.theme = value;
}

/** The panel starts open where it fits beside the tool, and closed on a small screen. */
export const panel = preference<"open" | "closed">(
  "pi-toolbox:assistant",
  () => (matchMedia("(min-width: 1200px)").matches ? "open" : "closed"),
);
