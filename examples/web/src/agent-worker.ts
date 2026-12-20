import { startSharedWorkerHost } from "@pi-web-harness/adapter-web/shared-worker";
import { hostOptions } from "./shared-options";

// The whole agent runtime lives here: one host for every tab of this origin.
// A run belongs to this worker, so it goes on when the tab that started it closes.
startSharedWorkerHost(hostOptions());
