# @pi-web/ui-react

React bindings for the client. They work the same on the web and in an
extension, because they only depend on `@pi-web/client`.

```tsx
import { ProviderSettings, SessionPanel } from "@pi-web/ui-react";
import "@pi-web/ui-react/styles.css";

function Assistant({ client }) {
  return (
    <>
      <SessionPanel client={client} />
      <ProviderSettings client={client} />
    </>
  );
}
```

| Export                          | Purpose                                                                                                                                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SessionPanel`                  | Session picker, model picker, transcript, composer, run status and a stop button. Shows thinking, tool calls with arguments, tool results and usage as plain text. Sessions can be renamed and deleted. |
| `ProviderSettings`              | Add a provider, store its key, test the connection, pick the default model                                                                                                                              |
| `useSession(client, sessionId)` | Follow one session. Returns `{ session, deleted, error }`. Unchanged messages keep their identity between renders.                                                                                      |
| `useProviders(client)`          | The providers the user configured. `status` is `"unavailable"` on a host with one fixed model.                                                                                                          |
| `useModels(client)`             | The models a run can name, and `defaultModel`                                                                                                                                                           |
| `invalidateModels(client)`      | Make the two hooks above load again, after your own code changed a provider                                                                                                                             |
| `styles.css`                    | Default styles, scoped under `.pi-panel` and `.pi-settings`                                                                                                                                             |

`ProviderSettings` takes two optional props. `kinds` lists the endpoint kinds
the host supports. `requestAccess` is called with the base URL from the click
that saves a provider, and an extension passes `requestEndpointPermission`
there.

The model picker appears when the host has models to choose from. It follows the
model of the session's last run until the user picks another.

The peer range covers React 18 and 19. The labels are currently in Chinese.

Part of [Pi Web Harness](../../README.md). See the [architecture](../../docs/architecture.md) for how the packages fit together.
