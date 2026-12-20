# @pi-web-harness/extension-tools

Ready-made tools for browser extensions built on
[Pi Web Harness](../../README.md). There are two entries, because an extension
has two places a tool can run.

## In a content script

A content script is the one place that can read a page. These tools need no
permission beyond the script's own access to the page.

```ts
// content.ts
import { provideContentTools } from "@pi-web-harness/adapter-webextension/content";
import {
  readPageText,
  readSelection,
} from "@pi-web-harness/extension-tools/content";

provideContentTools([readPageText(), readSelection()]);
```

| Tool                         | Model sees       | Returns                                                                   |
| ---------------------------- | ---------------- | ------------------------------------------------------------------------- |
| `readPageText({ maxChars })` | `read_page_text` | The title, the address and the visible text, 20 000 characters unless set |
| `readSelection()`            | `read_selection` | The text the user selected, or a line saying nothing is selected          |

The host asks the user before it runs either, unless your `toolPolicy` decides
otherwise. What they return is page content, and a page can be written to
mislead a model.

## In the background

```ts
// background.ts
import {
  activateTab,
  captureVisibleTab,
  listTabs,
} from "@pi-web-harness/extension-tools/background";

startExtensionHost({ tools: [listTabs(), activateTab()] /* ... */ });
```

| Tool                             | Model sees            | Manifest needs                       | Notes                                         |
| -------------------------------- | --------------------- | ------------------------------------ | --------------------------------------------- |
| `captureVisibleTab({ quality })` | `capture_visible_tab` | `activeTab`, or access to every site | Returns a JPEG. The model must accept images. |
| `listTabs()`                     | `list_tabs`           | `tabs`, to see titles and addresses  | Tells the model what the user has open        |
| `activateTab()`                  | `activate_tab`        | Nothing                              | Changes what the user sees                    |

Each of them asks first. Each carries `permissions`, the list in the third
column, so an extension can compare its manifest with the tools it registers:

```ts
const tools = [listTabs(), captureVisibleTab()];
const needed = new Set(tools.flatMap((tool) => tool.permissions));
```

A tool whose permission is missing fails with the browser's own message, which
the model reads and can pass on. The tools work in Chrome and in Firefox, in
Manifest V2 and V3: they call `browser` where it exists, whose calls return
promises in Firefox's Manifest V2 as well.

Part of [Pi Web Harness](../../README.md).
