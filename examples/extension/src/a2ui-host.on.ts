import { createA2uiFormat } from "@pi-web/a2ui/host";
import type { ResponseFormat } from "@pi-web/runtime-host";
import { a2uiDemoReply } from "../../shared/a2ui-demo";

// The host's side of generated interface. This module has no DOM code, so it
// runs in the service worker.
export const responseFormats: ResponseFormat[] | undefined = [
  createA2uiFormat(),
];
export const demoReply: ((input: string) => string | undefined) | undefined =
  a2uiDemoReply;
