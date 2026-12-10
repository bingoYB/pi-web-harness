import { createA2uiRenderer } from "@pi-web/a2ui/react";
import type { A2uiRenderer } from "@pi-web/ui-react";

// The panel's side of generated interface. No origin is allowed for media.
export const a2ui: A2uiRenderer | undefined = createA2uiRenderer();
