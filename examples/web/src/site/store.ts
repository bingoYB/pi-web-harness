import { useSyncExternalStore } from "react";
import {
  defaultOptions,
  type OptionValue,
  TOOL_IDS,
  TOOLS,
  type ToolId,
  type ToolState,
} from "./tools";

// What every tool holds: its fields and options. The pages and the
// assistant's tools change it through these functions, so a change the
// assistant makes is on screen at once, and one the user makes is what the
// assistant reads next.

/** Who made a change. A change by the assistant can be undone from the page. */
export type Author = "user" | "assistant";

export interface SiteState {
  tools: Record<ToolId, ToolState>;
  /** What a tool held before the assistant last changed it, and what it changed. */
  undo: Partial<Record<ToolId, { before: ToolState; what: string }>>;
}

const KEY = "pi-toolbox:tools";
/** Longer inputs are kept for this page only, not written to storage. */
const MAX_STORED = 100_000;

function initial(): SiteState {
  let saved: Partial<Record<ToolId, Partial<ToolState>>> = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {};
  } catch {
    // Storage that is refused or damaged starts the tools anew.
  }
  const tools = Object.fromEntries(
    TOOL_IDS.map((id) => {
      const tool = TOOLS[id];
      const own = saved[id];
      const fields = Object.fromEntries(
        tool.fields.map((field) => {
          const value = own?.fields?.[field.id];
          return [
            field.id,
            typeof value === "string" ? value : (tool.initial[field.id] ?? ""),
          ];
        }),
      );
      const options = defaultOptions(tool);
      for (const option of tool.options) {
        const value = own?.options?.[option.id];
        if (typeof value === typeof option.default)
          options[option.id] = value as OptionValue;
      }
      return [id, { fields, options }];
    }),
  ) as Record<ToolId, ToolState>;
  return { tools, undo: {} };
}

let state = initial();
const listeners = new Set<() => void>();
let saving: ReturnType<typeof setTimeout> | undefined;

function commit(next: SiteState) {
  state = next;
  for (const listener of listeners) listener();
  clearTimeout(saving);
  saving = setTimeout(() => {
    const kept = Object.fromEntries(
      TOOL_IDS.map((id) => {
        const { fields, options } = state.tools[id];
        const small = Object.fromEntries(
          Object.entries(fields).filter(
            ([, text]) => text.length <= MAX_STORED,
          ),
        );
        return [id, { fields: small, options }];
      }),
    );
    try {
      localStorage.setItem(KEY, JSON.stringify(kept));
    } catch {
      // Full or refused: the tools still work, they are just not kept.
    }
  }, 300);
}

export const getState = () => state;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTool(id: ToolId) {
  return useSyncExternalStore(subscribe, () => state.tools[id]);
}

export function useUndo(id: ToolId) {
  return useSyncExternalStore(subscribe, () => state.undo[id]);
}

function change(
  id: ToolId,
  next: ToolState,
  author: Author,
  what = "",
): ToolState {
  const before = state.tools[id];
  const undo = { ...state.undo };
  // The user's own edit takes the place of what could be undone.
  if (author === "assistant") undo[id] = { before, what };
  else delete undo[id];
  commit({ tools: { ...state.tools, [id]: next }, undo });
  return next;
}

export function setField(
  id: ToolId,
  field: string,
  text: string,
  author: Author = "user",
) {
  const current = state.tools[id];
  return change(
    id,
    { ...current, fields: { ...current.fields, [field]: text } },
    author,
    field,
  );
}

export function setOptions(
  id: ToolId,
  options: Record<string, OptionValue>,
  author: Author = "user",
) {
  const current = state.tools[id];
  return change(
    id,
    { ...current, options: { ...current.options, ...options } },
    author,
    "options",
  );
}

export function fillSample(id: ToolId) {
  const current = state.tools[id];
  change(id, { ...current, fields: { ...TOOLS[id].sample } }, "user");
}

export function clear(id: ToolId) {
  const current = state.tools[id];
  const empty = Object.fromEntries(
    Object.keys(current.fields).map((field) => [field, ""]),
  );
  change(id, { ...current, fields: empty }, "user");
}

/** Put back what the tool held before the assistant changed it. */
export function undo(id: ToolId) {
  const kept = state.undo[id];
  if (!kept) return;
  const rest = { ...state.undo };
  delete rest[id];
  commit({ tools: { ...state.tools, [id]: kept.before }, undo: rest });
}

/** Keep the tool as the assistant left it. */
export function dismissUndo(id: ToolId) {
  const rest = { ...state.undo };
  delete rest[id];
  commit({ ...state, undo: rest });
}
