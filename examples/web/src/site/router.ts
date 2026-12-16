import { useSyncExternalStore } from "react";
import { isToolId, type ToolId } from "./tools";

// Routes live in the address's hash, `#/json`, so that the built site works
// from any static server, which has only `index.html` to give.

export type Route =
  | { page: "home" }
  | { page: "examples" }
  | { page: "tool"; tool: ToolId };

export function parse(hash: string): Route {
  const path = hash.replace(/^#\/?/, "");
  if (path === "examples") return { page: "examples" };
  if (isToolId(path)) return { page: "tool", tool: path };
  return { page: "home" };
}

export const href = (route: Route) =>
  route.page === "home"
    ? "#/"
    : route.page === "examples"
      ? "#/examples"
      : `#/${route.tool}`;

let current = parse(location.hash);
const listeners = new Set<() => void>();
window.addEventListener("hashchange", () => {
  current = parse(location.hash);
  for (const listener of listeners) listener();
});

export const getRoute = () => current;

export function navigate(route: Route) {
  location.hash = href(route);
}

export function useRoute() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}
