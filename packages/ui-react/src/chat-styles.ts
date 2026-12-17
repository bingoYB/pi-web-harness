// The stylesheet of the chat app, as text. It is adopted by the shadow root
// the chat renders into, so no rule here reaches the application and none of
// the application's rules reach the chat. Colour, type and radius cross that
// boundary on purpose, through the `--pi-*` custom properties.

const dark = `
  --_bg: var(--pi-color-bg-dark, #171b19);
  --_surface: var(--pi-color-surface-dark, #212725);
  --_text: var(--pi-color-text-dark, #e8ece9);
  --_muted: var(--pi-color-muted-dark, #a9b4ae);
  --_border: var(--pi-color-border-dark, #3a4440);
  --_accent: var(--pi-color-accent-dark, #58c79c);
  --_on-accent: var(--pi-color-on-accent-dark, #0b1a14);
  --_danger: var(--pi-color-danger-dark, #ff9a85);
  --_user: var(--pi-color-user-dark, #25332d);
  --_code: var(--pi-color-code-dark, #10130f);
  --_shadow: 0 12px 40px rgb(0 0 0 / 0.6);
  color-scheme: dark;
`;

export const chatStyles = `
:host { display: block; }
.pi-root {
  all: initial;
  --_bg: var(--pi-color-bg, #ffffff);
  --_surface: var(--pi-color-surface, #f2f5f3);
  --_text: var(--pi-color-text, #1c2420);
  --_muted: var(--pi-color-muted, #55615b);
  --_border: var(--pi-color-border, #c9d2cd);
  --_accent: var(--pi-color-accent, #13654b);
  --_on-accent: var(--pi-color-on-accent, #ffffff);
  --_danger: var(--pi-color-danger, #a12a18);
  --_user: var(--pi-color-user, #e2eee8);
  --_code: var(--pi-color-code, #eef1ef);
  --_shadow: 0 12px 40px rgb(20 30 25 / 0.25);
  --_radius: var(--pi-radius, 10px);
  --_font: var(--pi-font, system-ui, -apple-system, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif);
  --_mono: var(--pi-font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  --_size: var(--pi-font-size, 14px);
  --_z: var(--pi-z-index, 2147483000);
  display: block;
  box-sizing: border-box;
  font: var(--_size)/1.5 var(--_font);
  color: var(--_text);
  color-scheme: light;
  text-align: start;
  -webkit-text-size-adjust: 100%;
}
.pi-root[data-theme="dark"] { ${dark} }
@media (prefers-color-scheme: dark) { .pi-root[data-theme="auto"] { ${dark} } }
.pi-root *, .pi-root *::before, .pi-root *::after { box-sizing: border-box; }
/* An inline chat fills its element. In one without a height it grows with the conversation, up to the viewport. */
.pi-root[data-layout="inline"] {
  display: flex; flex-direction: column; height: 100%; min-height: 360px;
  max-height: var(--pi-max-height, 100vh);
}
.pi-root [hidden] { display: none !important; }
.pi-root button, .pi-root input, .pi-root select, .pi-root textarea {
  font: inherit; color: inherit; margin: 0;
}
.pi-root :focus-visible { outline: 2px solid var(--_accent); outline-offset: 2px; }
.pi-sr {
  position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
  overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0;
}

.pi-window {
  display: flex; flex-direction: column; flex: 1; min-height: 0;
  overflow: hidden; background: var(--_bg); border: 1px solid var(--_border);
  border-radius: var(--_radius); container: pi / inline-size; position: relative;
}
.pi-root[data-layout="floating"] .pi-window {
  position: fixed; inset-inline-end: 20px; bottom: 84px; z-index: var(--_z);
  width: min(420px, calc(100vw - 24px)); height: min(640px, calc(100vh - 104px));
  min-height: 0; box-shadow: var(--_shadow);
}
.pi-launcher {
  position: fixed; inset-inline-end: 20px; bottom: 20px; z-index: var(--_z);
  width: 52px; height: 52px; display: grid; place-items: center; cursor: pointer;
  border: 0; border-radius: 50%; background: var(--_accent); color: var(--_on-accent) !important;
  box-shadow: var(--_shadow);
}

.pi-header {
  display: flex; align-items: center; gap: 6px; padding: 8px 10px;
  border-bottom: 1px solid var(--_border); background: var(--_surface); flex: none;
}
.pi-title {
  flex: 1; min-width: 0; margin: 0; font-size: 1em; font-weight: 600;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.pi-status { font-size: 0.85em; color: var(--_muted); white-space: nowrap; }
.pi-status[data-status="failed"], .pi-status[data-status="interrupted"] { color: var(--_danger); }
.pi-header-actions, .pi-header-actions > [data-custom-part] { display: flex; align-items: center; gap: 6px; }
.pi-icon {
  display: inline-grid; place-items: center; flex: none; width: 30px; height: 30px; padding: 0;
  cursor: pointer; border: 0; border-radius: 6px; background: none; color: var(--_muted) !important;
}
.pi-icon:hover { background: var(--_border); color: var(--_text) !important; }
.pi-icon svg, .pi-launcher svg { width: 18px; height: 18px; }
.pi-launcher svg { width: 24px; height: 24px; }

.pi-body { display: flex; flex: 1; min-height: 0; position: relative; }
.pi-sidebar {
  display: none; flex-direction: column; width: 240px; flex: none; min-height: 0;
  border-inline-end: 1px solid var(--_border); background: var(--_surface);
}
.pi-sidebar[data-open="true"] {
  display: flex; position: absolute; inset-block: 0; inset-inline-start: 0;
  width: min(280px, 86%); z-index: 2; box-shadow: var(--_shadow);
}
.pi-scrim {
  position: absolute; inset: 0; z-index: 1; border: 0; padding: 0; cursor: pointer;
  background: rgb(0 0 0 / 0.35);
}
@container pi (min-width: 720px) {
  .pi-sidebar, .pi-sidebar[data-open="true"] {
    display: flex; position: static; width: 240px; box-shadow: none;
  }
  .pi-scrim, .pi-menu { display: none; }
}
.pi-sidebar-top { display: flex; gap: 6px; padding: 8px; flex: none; }
.pi-search {
  flex: 1; min-width: 0; padding: 5px 8px; border: 1px solid var(--_border);
  border-radius: 6px; background: var(--_bg);
}
.pi-sessions { flex: 1; overflow-y: auto; margin: 0; padding: 0 6px 8px; list-style: none; }
.pi-sessions li { display: flex; align-items: center; gap: 2px; border-radius: 6px; }
.pi-sessions li[data-active="true"] { background: var(--_user); }
.pi-sessions li:hover { background: var(--_border); }
.pi-session {
  flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; padding: 7px 8px;
  cursor: pointer; border: 0; border-radius: 6px; background: none; text-align: start;
}
.pi-session span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pi-dot {
  flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--_accent);
}
.pi-sessions .pi-icon { width: 26px; height: 26px; }
.pi-sessions .pi-icon svg { width: 15px; height: 15px; }
.pi-session-edit { display: flex; flex-wrap: wrap; gap: 6px; padding: 6px; width: 100%; align-items: center; }
.pi-session-edit input { flex: 1; min-width: 0; padding: 4px 6px; border: 1px solid var(--_border); border-radius: 6px; background: var(--_bg); }
.pi-session-edit p { flex-basis: 100%; margin: 0; }
.pi-note { margin: 0; padding: 10px 12px; color: var(--_muted); }
.pi-suggestions { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 12px 12px; padding: 0; list-style: none; }
.pi-suggestions .pi-button { white-space: normal; text-align: start; }
.pi-after-answer { margin-top: 8px; }

.pi-main { display: flex; flex-direction: column; flex: 1; min-width: 0; min-height: 0; }
.pi-main-body { display: flex; flex-direction: column; flex: 1; min-height: 0; position: relative; }
.pi-earlier, .pi-more { display: flex; margin: 0 auto 12px; }
.pi-more { margin: 8px auto; flex: none; }
.pi-transcript { flex: 1; overflow-y: auto; padding: 12px; overscroll-behavior: contain; }
.pi-message {
  margin: 0 0 12px; content-visibility: auto; contain-intrinsic-size: auto 80px;
}
.pi-message[data-role="user"] {
  margin-inline-start: 12%; padding: 8px 12px; border-radius: var(--_radius); background: var(--_user);
}
.pi-message[data-role="note"] { color: var(--_muted); font-size: 0.9em; }
.pi-compaction { padding: 4px 0; border-block: 1px dashed var(--_border); }
.pi-compaction > summary { cursor: pointer; width: fit-content; border-radius: 4px; }
.pi-compaction > .pi-text { margin-top: 4px; padding-inline-start: 10px; border-inline-start: 2px solid var(--_border); }
.pi-image { display: block; max-width: min(100%, 320px); max-height: 240px; margin-top: 6px; border-radius: 8px; }
.pi-image[data-loading] { width: 96px; height: 72px; background: var(--_surface); }
.pi-role { display: block; font-size: 0.8em; font-weight: 600; color: var(--_muted); margin-bottom: 2px; }
.pi-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.pi-meta { display: block; margin-top: 4px; font-size: 0.8em; color: var(--_muted); }
.pi-jump {
  position: absolute; bottom: 8px; inset-inline-end: 16px; display: inline-grid; place-items: center;
  width: 32px; height: 32px; padding: 0; cursor: pointer; border-radius: 50%;
  border: 1px solid var(--_border); background: var(--_bg); color: var(--_text) !important;
  box-shadow: 0 2px 8px rgb(0 0 0 / 0.2);
}
.pi-jump svg { width: 16px; height: 16px; }
.pi-alert {
  margin: 0 0 12px; padding: 8px 12px; border-radius: 6px; border: 1px solid var(--_danger);
  color: var(--_danger); overflow-wrap: anywhere;
}
.pi-alert small { display: block; color: var(--_text); }

.pi-md > :first-child { margin-top: 0; }
.pi-md > :last-child { margin-bottom: 0; }
.pi-md p, .pi-md ul, .pi-md ol, .pi-md blockquote, .pi-md h3, .pi-md h4, .pi-md h5, .pi-md h6 {
  margin: 0 0 0.6em; overflow-wrap: anywhere;
}
.pi-md h3 { font-size: 1.2em; } .pi-md h4 { font-size: 1.1em; }
.pi-md h5, .pi-md h6 { font-size: 1em; }
.pi-md ul, .pi-md ol { padding-inline-start: 1.5em; }
.pi-md li > :last-child { margin-bottom: 0; }
.pi-md blockquote { padding-inline-start: 10px; border-inline-start: 3px solid var(--_border); color: var(--_muted); }
.pi-md a { color: var(--_accent); text-decoration: underline; }
.pi-md hr { border: 0; border-top: 1px solid var(--_border); margin: 0.8em 0; }
.pi-md code { font-family: var(--_mono); font-size: 0.92em; }
.pi-md :not(pre) > code { padding: 1px 4px; border-radius: 4px; background: var(--_code); }
.pi-md img { max-width: 100%; height: auto; border-radius: 6px; }
.pi-table { overflow-x: auto; margin: 0 0 0.6em; }
.pi-md table { border-collapse: collapse; }
.pi-md th, .pi-md td { padding: 4px 8px; border: 1px solid var(--_border); text-align: start; }
.pi-md th { background: var(--_surface); }
.pi-code { margin: 0 0 0.6em; border: 1px solid var(--_border); border-radius: 6px; overflow: hidden; }
.pi-code-bar {
  display: flex; justify-content: space-between; align-items: center; padding: 2px 4px 2px 10px;
  font-size: 0.8em; color: var(--_muted); background: var(--_surface); border-bottom: 1px solid var(--_border);
}
.pi-code-bar button {
  padding: 2px 8px; cursor: pointer; border: 0; border-radius: 4px; background: none; color: var(--_muted) !important;
}
.pi-code-bar button:hover { background: var(--_border); }
.pi-code pre, .pi-tool pre {
  margin: 0; padding: 10px; overflow: auto; max-height: 360px; font-family: var(--_mono);
  font-size: 0.92em; line-height: 1.45; background: var(--_code); white-space: pre; tab-size: 2;
}
.pi-tool pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 220px; }
[data-token="comment"] { color: var(--_muted); font-style: italic; }
[data-token="string"] { color: var(--pi-color-token-string, #0a6e31); }
[data-token="number"] { color: var(--pi-color-token-number, #8a4a00); }
[data-token="keyword"] { color: var(--pi-color-token-keyword, #7a2aa8); font-weight: 600; }
.pi-root[data-theme="dark"] [data-token="string"] { color: var(--pi-color-token-string-dark, #8fd4a4); }
.pi-root[data-theme="dark"] [data-token="number"] { color: var(--pi-color-token-number-dark, #f0b46a); }
.pi-root[data-theme="dark"] [data-token="keyword"] { color: var(--pi-color-token-keyword-dark, #d3a4f5); }
@media (prefers-color-scheme: dark) {
  .pi-root[data-theme="auto"] [data-token="string"] { color: var(--pi-color-token-string-dark, #8fd4a4); }
  .pi-root[data-theme="auto"] [data-token="number"] { color: var(--pi-color-token-number-dark, #f0b46a); }
  .pi-root[data-theme="auto"] [data-token="keyword"] { color: var(--pi-color-token-keyword-dark, #d3a4f5); }
}

.pi-details { margin: 0 0 0.6em; color: var(--_muted); }
.pi-details > summary { cursor: pointer; width: fit-content; border-radius: 4px; }
.pi-details > .pi-text { margin-top: 4px; padding-inline-start: 10px; border-inline-start: 2px solid var(--_border); }
.pi-tool { margin: 0 0 0.6em; border: 1px solid var(--_border); border-radius: 6px; overflow: hidden; }
.pi-generated {
  margin: 0 0 0.6em; padding: 1.6em 0.75em 0.75em; position: relative;
  border: 1px dashed var(--_border); border-radius: 6px; overflow: auto;
  color-scheme: inherit;
  --a2ui-color-background: transparent;
  --a2ui-color-on-background: var(--_text);
  --a2ui-color-surface: var(--_surface);
  --a2ui-color-on-surface: var(--_text);
  --a2ui-color-primary: var(--_accent);
  --a2ui-color-on-primary: var(--_on-accent);
  --a2ui-color-border: var(--_border);
  --a2ui-color-input: var(--_bg);
  --a2ui-color-on-input: var(--_text);
  --a2ui-font-size: 1em;
}
.pi-generated-label {
  position: absolute; top: 0.3em; left: 0.75em;
  font-size: 0.75em; color: var(--_muted); letter-spacing: 0.02em;
}
.pi-generated-ask {
  display: flex; flex-wrap: wrap; align-items: center; gap: 0.5em;
  margin-top: 0.6em; padding-top: 0.6em; border-top: 1px solid var(--_border);
  overflow-wrap: anywhere;
}
.pi-generated-blocked {
  display: inline-block; padding: 0.3em 0.5em; border: 1px dashed var(--_border);
  border-radius: 4px; color: var(--_muted); font-size: 0.9em;
}
.pi-tool > details > summary {
  display: flex; align-items: center; gap: 8px; padding: 6px 10px; cursor: pointer; background: var(--_surface);
}
.pi-tool > details > summary::before { content: "▸"; color: var(--_muted); }
.pi-tool > details[open] > summary::before { content: "▾"; }
.pi-tool-name { font-family: var(--_mono); font-size: 0.92em; font-weight: 600; }
.pi-tool-status { margin-inline-start: auto; font-size: 0.85em; color: var(--_muted); }
.pi-tool[data-status="failed"] .pi-tool-status, .pi-tool[data-status="unknown"] .pi-tool-status { color: var(--_danger); }
.pi-tool[data-waiting] .pi-tool-status { color: var(--_accent); font-weight: 600; }
.pi-tool-label { display: block; padding: 4px 10px 0; font-size: 0.8em; color: var(--_muted); background: var(--_code); }
.pi-tool-name.pi-tool-label { padding: 6px 10px; background: var(--_surface); }
.pi-tool [data-error="true"] pre { color: var(--_danger); }

.pi-approvals { flex: none; padding: 0 10px; }
.pi-approval {
  margin: 8px 0 0; padding: 8px 10px 10px; min-width: 0;
  border: 1px solid var(--_accent); border-radius: 8px; background: var(--_surface);
}
.pi-approval legend { padding: 0 4px; font-weight: 600; overflow-wrap: anywhere; }
.pi-approval pre {
  margin: 4px 0 0; padding: 6px 8px; max-height: 9em; overflow: auto; border-radius: 6px;
  background: var(--_code); font-family: var(--_mono); font-size: 0.88em; white-space: pre-wrap; overflow-wrap: anywhere;
}
.pi-approval[data-destructive] { border-color: var(--_danger); }
.pi-approval-tool { display: block; padding: 0 4px; font-family: var(--_mono); font-size: 0.82em; color: var(--_muted); overflow-wrap: anywhere; }
.pi-approval-target { margin: 6px 4px 0; font-weight: 600; overflow-wrap: anywhere; white-space: pre-wrap; }
.pi-approval-description { margin: 4px 4px 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.pi-approval-arguments { margin: 6px 4px 0; color: var(--_muted); }
.pi-approval-arguments > summary { cursor: pointer; width: fit-content; border-radius: 4px; font-size: 0.88em; }
.pi-approval-arguments pre { color: var(--_text); }
.pi-approval-expires { margin: 6px 4px 0; font-size: 0.85em; color: var(--_muted); }
.pi-approval-custom { margin: 8px 0 0; min-width: 0; }
.pi-approval-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.pi-resume-call { margin-top: 6px; }
.pi-resume-call label { display: inline-flex; align-items: center; gap: 4px; margin: 4px 14px 0 0; }
.pi-attachments { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 8px; padding: 0; list-style: none; }
.pi-attachments li { position: relative; }
.pi-attachments img { display: block; width: 56px; height: 56px; object-fit: cover; border-radius: 6px; border: 1px solid var(--_border); }
.pi-attachments .pi-icon {
  position: absolute; top: -7px; inset-inline-end: -7px; width: 20px; height: 20px; border-radius: 50%;
  border: 1px solid var(--_border); background: var(--_bg);
}
.pi-attachments .pi-icon svg { width: 12px; height: 12px; }

.pi-composer { flex: none; padding: 8px 10px 10px; border-top: 1px solid var(--_border); }
.pi-composer textarea {
  display: block; width: 100%; resize: none; padding: 8px 10px; max-height: 12em;
  border: 1px solid var(--_border); border-radius: 8px; background: var(--_bg);
}
.pi-composer-row { display: flex; align-items: center; gap: 8px; margin-top: 6px; }
.pi-composer-row label { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; color: var(--_muted); font-size: 0.9em; }
.pi-composer-row select, .pi-settings select, .pi-settings input, .pi-settings textarea {
  min-width: 0; max-width: 100%; padding: 5px 8px; border: 1px solid var(--_border); border-radius: 6px; background: var(--_bg);
}
.pi-composer-row select { flex: 1; }
.pi-composer-row label[data-control="thinking"] { flex: 0 1 auto; }
.pi-spacer { flex: 1; }
.pi-button {
  display: inline-flex; align-items: center; gap: 6px; padding: 6px 14px; cursor: pointer;
  border: 1px solid var(--_accent); border-radius: 6px; background: var(--_accent);
  color: var(--_on-accent) !important; font-weight: 600; white-space: nowrap;
}
.pi-button:disabled { cursor: default; opacity: 0.55; }
.pi-button[data-quiet] { background: none; color: var(--_text) !important; border-color: var(--_border); font-weight: 400; }
.pi-button[data-danger] { background: none; color: var(--_danger) !important; border-color: var(--_danger); font-weight: 400; }
.pi-button svg { width: 15px; height: 15px; }

.pi-settings-view { flex: 1; min-width: 0; overflow-y: auto; padding: 12px; }
.pi-settings label { display: flex; flex-direction: column; gap: 3px; margin: 0 0 10px; color: var(--_muted); font-size: 0.9em; }
.pi-settings label > * { color: var(--_text); font-size: var(--_size); }
.pi-settings textarea { resize: vertical; font-family: var(--_mono); }
.pi-toolbar { display: flex; align-items: center; justify-content: space-between; margin: 0 0 10px; }
.pi-providers { margin: 0 0 12px; padding: 0; list-style: none; display: flex; flex-wrap: wrap; gap: 8px; }
.pi-providers li { display: flex; flex-direction: column; gap: 2px; }
.pi-settings small { color: var(--_muted); font-size: 0.8em; }
.pi-settings button {
  padding: 5px 12px; cursor: pointer; border: 1px solid var(--_accent); border-radius: 6px;
  background: var(--_accent); color: var(--_on-accent) !important; white-space: nowrap;
}
.pi-settings button:disabled { cursor: default; opacity: 0.55; }
.pi-settings .pi-provider, .pi-settings .pi-quiet {
  background: var(--_bg); color: var(--_text) !important; border-color: var(--_border);
}
.pi-settings .pi-provider[aria-pressed="true"] { border-color: var(--_accent); background: var(--_user); font-weight: 600; }
.pi-provider-form { margin: 0 0 12px; padding: 10px; border: 1px solid var(--_border); border-radius: 8px; }
.pi-settings fieldset { margin: 0 0 10px; padding: 4px 10px 0; border: 1px solid var(--_border); border-radius: 6px; }
.pi-settings legend { padding: 0 4px; color: var(--_muted); font-size: 0.9em; }
.pi-settings .pi-check { flex-direction: row; align-items: center; gap: 6px; color: var(--_text); }
.pi-actions { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; margin: 0 0 10px; }
.pi-settings p { margin: 0 0 10px; overflow-wrap: anywhere; }
.pi-settings p[data-ok="true"] { color: var(--_accent); }
.pi-settings p[data-ok="false"], .pi-settings p[role="alert"] { color: var(--_danger); }
.pi-settings p small { display: block; }
`;
