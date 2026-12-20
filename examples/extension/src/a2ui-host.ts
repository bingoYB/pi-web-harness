import type { ResponseFormat } from "@pi-web-harness/runtime-host";

// Generated interface is off in the default build, and none of its code is in
// the bundle. `vite build --mode a2ui` swaps this module for `a2ui-host.on.ts`.
export const responseFormats: ResponseFormat[] | undefined = undefined;
export const demoReply: ((input: string) => string | undefined) | undefined =
  undefined;
