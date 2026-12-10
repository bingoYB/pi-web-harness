import {
  ProviderSettings,
  type ProviderSettingsProps,
} from "./provider-settings.js";

/**
 * The settings page of the chat. It is a module of its own so that the forms
 * load when the user opens them, not with the first message.
 */
export default function SettingsView(props: ProviderSettingsProps) {
  return (
    <div className="pi-settings-view" data-testid="settings-view">
      <ProviderSettings {...props} />
    </div>
  );
}
