import { tokenDeclarations } from "./tokens.js";

// The stylesheet of the chat app, as text. It has no comments of its own,
// because they would ship: an empty conversation sits in the middle, the
// steps of one answer share one column of bubbles, a tool's name without a
// label is set as code, and the question before a call has its title inside
// the card.
//
// The stylesheet is adopted by the shadow root the chat renders into, so no
// rule here reaches the application and none of the application's rules reach
// the chat. The design tokens cross that boundary on purpose, as the `--pi-*`
// custom properties: every colour, size and font below is read from one of
// them, through its private `--_` name. The application's content can have a
// shadow root of its own inside, `.pi-own`, with the application's sheets.

const dark = `${tokenDeclarations(true)} color-scheme: dark;`;

export const chatStyles = `
:host { display: block; }
.pi-root {
  all: initial;
  ${tokenDeclarations(false)}
  --_s1: var(--_space); --_s2: calc(var(--_space) * 2);
  --_s3: calc(var(--_space) * 3); --_s4: calc(var(--_space) * 4);
  display: block; box-sizing: border-box;
  font: var(--_font-size)/var(--_line-height) var(--_font);
  color: var(--_text); color-scheme: light; text-align: start;
  accent-color: var(--_accent); scrollbar-color: var(--_border) transparent;
  -webkit-text-size-adjust: 100%;
}
.pi-root[data-theme="dark"] { ${dark} }
@media (prefers-color-scheme: dark) { .pi-root[data-theme="auto"] { ${dark} } }
.pi-root *, .pi-root *::before, .pi-root *::after { box-sizing: border-box; }
.pi-root[data-layout="inline"] {
  display: flex; flex-direction: column; height: 100%; min-height: 360px;
  max-height: var(--_max-height);
}
.pi-root [hidden] { display: none !important; }
.pi-root button, .pi-root input, .pi-root select, .pi-root textarea {
  font: inherit; color: inherit; margin: 0;
}
.pi-root :focus-visible { outline: 2px solid var(--_accent); outline-offset: 2px; }
.pi-transcript, .pi-sessions, .pi-settings-view, .pi-root pre { scrollbar-width: thin; }
.pi-sr {
  position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
  overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0;
}

.pi-window {
  display: flex; flex-direction: column; flex: 1; min-height: 0; overflow: hidden;
  background: var(--_bg); border: 1px solid var(--_border);
  border-radius: var(--_radius-large); container: pi / inline-size; position: relative;
}
.pi-root[data-layout="floating"] .pi-window {
  position: fixed; inset-inline-end: 20px; bottom: 88px; z-index: var(--_z-index);
  width: min(var(--_window-width), calc(100vw - 24px));
  height: min(var(--_window-height), calc(100vh - 108px));
  min-height: 0; box-shadow: var(--_shadow);
}
.pi-launcher {
  position: fixed; inset-inline-end: 20px; bottom: 20px; z-index: var(--_z-index);
  width: 52px; height: 52px; display: grid; place-items: center; cursor: pointer;
  border: 0; border-radius: 50%; background: var(--_accent); color: var(--_on-accent) !important;
  box-shadow: var(--_shadow);
}

.pi-header {
  display: flex; align-items: center; gap: var(--_s1); padding: var(--_s2) var(--_s2) var(--_s2) var(--_s3);
  border-bottom: 1px solid var(--_border); background: var(--_bg); flex: none;
}
.pi-title {
  flex: 1; min-width: 0; margin: 0; font-size: 1em; font-weight: 600;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.pi-status { padding-inline: var(--_s1); font-size: 0.8em; color: var(--_muted); white-space: nowrap; }
.pi-status[data-status="failed"], .pi-status[data-status="interrupted"] { color: var(--_danger); }
.pi-header-actions, .pi-header-actions > [data-custom-part] { display: flex; align-items: center; gap: var(--_s1); }
.pi-icon {
  display: inline-grid; place-items: center; flex: none; width: 32px; height: 32px; padding: 0;
  cursor: pointer; border: 0; border-radius: var(--_radius); background: none; color: var(--_muted) !important;
}
.pi-icon:hover:not(:disabled) { background: var(--_hover); color: var(--_text) !important; }
.pi-icon:disabled { cursor: default; opacity: 0.4; }
.pi-icon svg { width: 18px; height: 18px; }
.pi-launcher svg { width: 24px; height: 24px; }

.pi-body { display: flex; flex: 1; min-height: 0; position: relative; }
.pi-sidebar {
  display: none; flex-direction: column; width: var(--_sidebar-width); flex: none; min-height: 0;
  border-inline-end: 1px solid var(--_border); background: var(--_surface);
}
.pi-sidebar[data-open="true"] {
  display: flex; position: absolute; inset-block: 0; inset-inline-start: 0;
  width: min(var(--_sidebar-width), 86%); z-index: 2; box-shadow: var(--_shadow);
}
.pi-scrim {
  position: absolute; inset: 0; z-index: 1; border: 0; padding: 0; cursor: pointer;
  background: rgb(0 0 0 / 0.3);
}
@container pi (min-width: 720px) {
  .pi-sidebar, .pi-sidebar[data-open="true"] {
    display: flex; position: static; width: var(--_sidebar-width); box-shadow: none;
  }
  .pi-scrim, .pi-menu { display: none; }
}
.pi-sidebar-top { display: flex; gap: var(--_s1); padding: var(--_s3) var(--_s2) var(--_s2); flex: none; }
.pi-search, .pi-session-edit input, .pi-settings input, .pi-settings select, .pi-settings textarea {
  min-width: 0; max-width: 100%; padding: 6px 10px; border: 1px solid var(--_border);
  border-radius: var(--_radius); background: var(--_bg);
}
.pi-search { flex: 1; }
.pi-search:focus-visible, .pi-session-edit input:focus-visible, .pi-settings input:focus-visible,
.pi-settings select:focus-visible, .pi-settings textarea:focus-visible {
  outline: none; border-color: var(--_accent); box-shadow: 0 0 0 3px var(--_accent-soft);
}
.pi-sessions { flex: 1; overflow-y: auto; margin: 0; padding: 0 var(--_s2) var(--_s2); list-style: none; }
.pi-sessions li { display: flex; align-items: center; gap: 2px; margin-bottom: 2px; border-radius: var(--_radius); }
.pi-sessions li:hover { background: var(--_hover); }
.pi-sessions li[data-active="true"] { background: var(--_accent-soft); }
.pi-session {
  flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; padding: var(--_s2) 10px;
  cursor: pointer; border: 0; border-radius: var(--_radius); background: none; text-align: start;
}
.pi-sessions li[data-active="true"] .pi-session { font-weight: 500; }
.pi-session span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pi-dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--_accent); }
.pi-sessions .pi-icon { width: 28px; height: 28px; }
.pi-sessions .pi-icon svg { width: 15px; height: 15px; }
.pi-session-edit { display: flex; flex-wrap: wrap; gap: 6px; padding: 6px; width: 100%; align-items: center; }
.pi-session-edit input { flex: 1; padding: 4px 8px; }
.pi-session-edit p { flex-basis: 100%; margin: 0; }
.pi-note { margin: 0; padding: var(--_s2) var(--_s3); color: var(--_muted); }

.pi-main { display: flex; flex-direction: column; flex: 1; min-width: 0; min-height: 0; }
.pi-main-body { display: flex; flex-direction: column; flex: 1; min-height: 0; position: relative; }
.pi-transcript {
  display: flex; flex-direction: column; flex: 1; overflow-y: auto;
  padding: var(--_s4) var(--_s3); overscroll-behavior: contain;
}
.pi-transcript > * { margin: 0; }
.pi-transcript > * + * { margin-top: var(--_s3); }
.pi-empty, .pi-transcript > .pi-note {
  display: flex; flex-direction: column; align-items: center; gap: var(--_s3);
  margin: auto; padding: var(--_s4) var(--_s2); max-width: 36em; text-align: center;
}
.pi-empty > .pi-note { padding: 0; }
.pi-suggestions {
  display: flex; flex-wrap: wrap; justify-content: center; gap: var(--_s2);
  margin: 0; padding: 0; list-style: none;
}
.pi-suggestions .pi-button { white-space: normal; text-align: start; border-radius: 999px; padding: 6px 14px; }
.pi-earlier, .pi-more { display: flex; align-self: center; }
.pi-more { margin: var(--_s2) auto; flex: none; }
.pi-message {
  min-width: 0; max-width: 100%; align-self: flex-start; padding: var(--_s2) var(--_s3);
  border-radius: var(--_radius-large); background: var(--_assistant);
  content-visibility: auto; contain-intrinsic-size: auto 80px;
}
.pi-message > :last-child { margin-bottom: 0; }
.pi-message[data-role="user"] { align-self: flex-end; max-width: 85%; background: var(--_user); color: var(--_on-user); }
.pi-message:not([data-role="user"]) + .pi-message:not([data-role="user"]) { margin-top: var(--_s1); }
.pi-message[data-role="note"] { align-self: stretch; padding: 0; background: none; color: var(--_muted); font-size: 0.9em; }
.pi-after-answer { margin-top: var(--_s2); }
.pi-own { display: contents; }
.pi-compaction { padding: var(--_s1) 0; border-block: 1px dashed var(--_border); }
.pi-compaction > summary, .pi-details > summary, .pi-approval-arguments > summary {
  cursor: pointer; width: fit-content; border-radius: var(--_radius-small);
}
.pi-compaction > .pi-text, .pi-details > .pi-text {
  margin-top: 6px; padding-inline-start: var(--_s3); border-inline-start: 2px solid var(--_border);
}
.pi-image { display: block; max-width: min(100%, 320px); max-height: 240px; margin-top: 6px; border-radius: var(--_radius); }
.pi-image[data-loading] { width: 96px; height: 72px; background: var(--_hover); }
.pi-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.pi-meta { display: block; margin-top: 6px; font-size: 0.75em; color: var(--_muted); }
.pi-jump {
  position: absolute; bottom: var(--_s3); inset-inline-end: var(--_s4); display: inline-grid; place-items: center;
  width: 32px; height: 32px; padding: 0; cursor: pointer; border-radius: 50%;
  border: 1px solid var(--_border); background: var(--_bg); color: var(--_text) !important;
  box-shadow: 0 2px 8px rgb(0 0 0 / 0.12);
}
.pi-jump svg { width: 16px; height: 16px; }
.pi-alert {
  padding: var(--_s2) var(--_s3); border-radius: var(--_radius);
  background: var(--_danger-soft); color: var(--_danger); overflow-wrap: anywhere;
}
.pi-alert small { display: block; margin-top: 2px; color: var(--_text); }

.pi-md > :first-child { margin-top: 0; }
.pi-md > :last-child { margin-bottom: 0; }
.pi-md p, .pi-md ul, .pi-md ol, .pi-md blockquote, .pi-md h3, .pi-md h4, .pi-md h5, .pi-md h6 {
  margin: 0 0 0.75em; overflow-wrap: anywhere;
}
.pi-md h3, .pi-md h4, .pi-md h5, .pi-md h6 { font-weight: 600; line-height: 1.4; }
.pi-md h3 { font-size: 1.15em; } .pi-md h4 { font-size: 1.05em; }
.pi-md h5, .pi-md h6 { font-size: 1em; }
.pi-md ul, .pi-md ol { padding-inline-start: 1.4em; }
.pi-md li + li { margin-top: 0.25em; }
.pi-md li > :last-child { margin-bottom: 0; }
.pi-md blockquote { padding-inline-start: var(--_s3); border-inline-start: 3px solid var(--_border); color: var(--_muted); }
.pi-md a { color: var(--_accent); text-decoration: underline; text-underline-offset: 2px; }
.pi-md hr { border: 0; border-top: 1px solid var(--_border); margin: 0.9em 0; }
.pi-md code { font-family: var(--_font-mono); font-size: 0.9em; }
.pi-md :not(pre) > code {
  padding: 1px 5px; border-radius: var(--_radius-small);
  background: color-mix(in srgb, var(--_text) 8%, transparent);
}
.pi-md img { max-width: 100%; height: auto; border-radius: var(--_radius); }
.pi-table { overflow-x: auto; margin: 0 0 0.75em; }
.pi-md table { border-collapse: collapse; }
.pi-md th, .pi-md td { padding: 6px 10px; border: 1px solid var(--_border); text-align: start; }
.pi-md th { background: var(--_surface); font-weight: 600; }
.pi-code {
  margin: 0 0 0.75em; border: 1px solid var(--_border); border-radius: var(--_radius);
  overflow: hidden; background: var(--_code);
}
.pi-code-bar {
  display: flex; justify-content: space-between; align-items: center; padding: 2px 4px 2px var(--_s3);
  font-size: 0.8em; color: var(--_muted); background: var(--_surface); border-bottom: 1px solid var(--_border);
}
.pi-code-bar button {
  padding: 2px 8px; cursor: pointer; border: 0; border-radius: var(--_radius-small);
  background: none; color: var(--_muted) !important;
}
.pi-code-bar button:hover { background: var(--_hover); color: var(--_text) !important; }
.pi-code pre, .pi-tool pre {
  margin: 0; padding: 10px var(--_s3); overflow: auto; max-height: 360px; font-family: var(--_font-mono);
  font-size: 0.9em; line-height: 1.5; background: var(--_code); white-space: pre; tab-size: 2;
}
.pi-tool pre {
  white-space: pre-wrap; overflow-wrap: anywhere; max-height: 220px;
  border: 1px solid var(--_border); border-radius: var(--_radius);
}
[data-token="comment"] { color: var(--_muted); font-style: italic; }
[data-token="string"] { color: var(--_token-string); }
[data-token="number"] { color: var(--_token-number); }
[data-token="keyword"] { color: var(--_token-keyword); font-weight: 600; }

.pi-details { margin: 0 0 0.75em; color: var(--_muted); }
.pi-tool { margin: 0 0 var(--_s2); }
.pi-tool > details > summary {
  display: flex; align-items: center; gap: 6px; cursor: pointer; list-style: none;
  width: fit-content; max-width: 100%; border-radius: var(--_radius-small); color: var(--_muted);
}
.pi-tool > details > summary::-webkit-details-marker { display: none; }
.pi-tool > details > summary::before { content: "▸" / ""; font-size: 0.8em; }
.pi-tool > details[open] > summary::before { content: "▾" / ""; }
.pi-tool-name { color: var(--_text); font-weight: 500; overflow-wrap: anywhere; }
.pi-tool-name:not([title]) { font-family: var(--_font-mono); font-size: 0.9em; }
.pi-tool-status { font-size: 0.85em; white-space: nowrap; }
.pi-tool-status::before { content: "· " / ""; }
.pi-tool[data-status="failed"] .pi-tool-status, .pi-tool[data-status="unknown"] .pi-tool-status { color: var(--_danger); }
.pi-tool[data-waiting] .pi-tool-status { color: var(--_accent); font-weight: 600; }
.pi-tool-label { display: block; margin: var(--_s2) 0 var(--_s1); font-size: 0.8em; color: var(--_muted); }
.pi-tool-name.pi-tool-label { margin-top: 0; color: var(--_text); }
.pi-tool [data-error="true"] pre { color: var(--_danger); }
.pi-generated {
  margin: 0 0 0.75em; padding: 1.8em var(--_s3) var(--_s3); position: relative;
  border: 1px solid var(--_border); border-radius: var(--_radius); background: var(--_bg); overflow: auto;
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
  position: absolute; top: 0.4em; inset-inline-start: var(--_s3);
  font-size: 0.75em; color: var(--_muted); letter-spacing: 0.02em;
}
.pi-generated-ask {
  display: flex; flex-wrap: wrap; align-items: center; gap: 0.5em;
  margin-top: 0.6em; padding-top: 0.6em; border-top: 1px solid var(--_border);
  overflow-wrap: anywhere;
}
.pi-generated-blocked {
  display: inline-block; padding: 0.3em 0.5em; border: 1px dashed var(--_border);
  border-radius: var(--_radius-small); color: var(--_muted); font-size: 0.9em;
}

.pi-approvals { flex: none; padding: 0 var(--_s3); }
.pi-approval {
  margin: var(--_s2) 0 0; padding: var(--_s3); min-width: 0;
  border: 1px solid var(--_border); border-radius: var(--_radius-large); background: var(--_surface);
}
.pi-approval legend { float: left; width: 100%; padding: 0; font-weight: 600; overflow-wrap: anywhere; }
.pi-approval legend + * { clear: both; }
.pi-approval[data-destructive] {
  border-color: color-mix(in srgb, var(--_danger) 35%, var(--_bg)); background: var(--_danger-soft);
}
.pi-approval pre {
  margin: var(--_s1) 0 0; padding: var(--_s2) 10px; max-height: 9em; overflow: auto;
  border: 1px solid var(--_border); border-radius: var(--_radius); background: var(--_code);
  font-family: var(--_font-mono); font-size: 0.85em; white-space: pre-wrap; overflow-wrap: anywhere;
}
.pi-approval-tool { display: block; font-family: var(--_font-mono); font-size: 0.8em; color: var(--_muted); overflow-wrap: anywhere; }
.pi-approval-target { margin: var(--_s2) 0 0; font-weight: 600; overflow-wrap: anywhere; white-space: pre-wrap; }
.pi-approval-description { margin: var(--_s1) 0 0; overflow-wrap: anywhere; white-space: pre-wrap; }
.pi-approval-arguments { margin: var(--_s2) 0 0; color: var(--_muted); }
.pi-approval-arguments > summary { font-size: 0.88em; }
.pi-approval-arguments pre { color: var(--_text); }
.pi-approval-expires { margin: var(--_s2) 0 0; font-size: 0.85em; color: var(--_muted); }
.pi-approval-custom { margin: var(--_s2) 0 0; min-width: 0; }
.pi-approval-actions { display: flex; flex-wrap: wrap; gap: var(--_s2); margin-top: var(--_s3); }
.pi-resume-call { margin-top: 6px; }
.pi-resume-call label { display: inline-flex; align-items: center; gap: 6px; margin: var(--_s1) 14px 0 0; }

.pi-composer { flex: none; padding: var(--_s2) var(--_s3) var(--_s3); }
.pi-composer-box {
  padding: var(--_s2) var(--_s2) 6px; border: 1px solid var(--_border);
  border-radius: var(--_radius-large); background: var(--_bg);
}
.pi-composer-box:focus-within { border-color: var(--_accent); box-shadow: 0 0 0 3px var(--_accent-soft); }
.pi-composer textarea {
  display: block; width: 100%; resize: none; padding: var(--_s1) 6px; max-height: 12em;
  border: 0; background: none;
}
.pi-composer textarea:focus-visible { outline: none; }
.pi-attachments { display: flex; flex-wrap: wrap; gap: var(--_s2); margin: var(--_s1) var(--_s1) var(--_s2); padding: 0; list-style: none; }
.pi-attachments li { position: relative; }
.pi-attachments img { display: block; width: 56px; height: 56px; object-fit: cover; border-radius: var(--_radius); border: 1px solid var(--_border); }
.pi-attachments .pi-icon {
  position: absolute; top: -7px; inset-inline-end: -7px; width: 20px; height: 20px; border-radius: 50%;
  border: 1px solid var(--_border); background: var(--_bg);
}
.pi-attachments .pi-icon svg { width: 12px; height: 12px; }
.pi-composer-row { display: flex; align-items: center; gap: var(--_s1); margin-top: var(--_s1); }
.pi-composer-row > button:first-of-type { margin-inline-start: auto; }
.pi-composer-row label { display: flex; align-items: center; min-width: 0; }
.pi-composer-row select {
  min-width: 0; max-width: 100%; padding: var(--_s1) 6px; cursor: pointer; border: 0;
  border-radius: var(--_radius); background: none; color: var(--_muted); font-size: 0.9em; text-overflow: ellipsis;
}
.pi-composer-row select:hover:not(:disabled) { background: var(--_hover); color: var(--_text); }
.pi-spacer { flex: 1; }
.pi-button {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 6px 14px;
  cursor: pointer; border: 1px solid transparent; border-radius: var(--_radius);
  background: var(--_accent); color: var(--_on-accent) !important; font-weight: 500; white-space: nowrap;
}
.pi-button:hover:not(:disabled) { background: color-mix(in srgb, var(--_accent) 88%, #000); }
.pi-button:disabled { cursor: default; opacity: 0.5; }
.pi-button[data-quiet] { background: var(--_bg); color: var(--_text) !important; border-color: var(--_border); font-weight: 400; }
.pi-button[data-quiet]:hover:not(:disabled) { background: var(--_hover); }
.pi-button[data-danger] { background: var(--_danger); color: var(--_bg) !important; }
.pi-button[data-danger]:hover:not(:disabled) { background: color-mix(in srgb, var(--_danger) 88%, #000); }
.pi-button svg { width: 15px; height: 15px; }
.pi-button.pi-send { width: 32px; height: 32px; padding: 0; border-radius: 50%; }
.pi-button.pi-send:disabled { background: var(--_hover); color: var(--_muted) !important; opacity: 1; }
.pi-button.pi-send svg { width: 17px; height: 17px; }

.pi-settings-view { flex: 1; min-width: 0; overflow-y: auto; padding: var(--_s4); }
.pi-settings label { display: flex; flex-direction: column; gap: var(--_s1); margin: 0 0 var(--_s3); color: var(--_muted); font-size: 0.9em; }
.pi-settings label > * { color: var(--_text); font-size: var(--_font-size); }
.pi-settings textarea { resize: vertical; font-family: var(--_font-mono); }
.pi-toolbar { display: flex; align-items: center; justify-content: space-between; margin: 0 0 var(--_s3); }
.pi-providers { margin: 0 0 var(--_s3); padding: 0; list-style: none; display: flex; flex-wrap: wrap; gap: var(--_s2); }
.pi-providers li { display: flex; flex-direction: column; gap: 2px; }
.pi-settings small { color: var(--_muted); font-size: 0.8em; }
.pi-settings button {
  padding: 6px 14px; cursor: pointer; border: 1px solid transparent; border-radius: var(--_radius);
  background: var(--_accent); color: var(--_on-accent) !important; font-weight: 500; white-space: nowrap;
}
.pi-settings button:disabled { cursor: default; opacity: 0.5; }
.pi-settings .pi-provider, .pi-settings .pi-quiet {
  background: var(--_bg); color: var(--_text) !important; border-color: var(--_border); font-weight: 400;
}
.pi-settings .pi-provider[aria-pressed="true"] { border-color: var(--_accent); background: var(--_accent-soft); font-weight: 600; }
.pi-provider-form { margin: 0 0 var(--_s3); padding: var(--_s3); border: 1px solid var(--_border); border-radius: var(--_radius-large); }
.pi-settings fieldset { margin: 0 0 var(--_s3); padding: var(--_s1) var(--_s3) 0; border: 1px solid var(--_border); border-radius: var(--_radius); }
.pi-settings legend { padding: 0 var(--_s1); color: var(--_muted); font-size: 0.9em; }
.pi-settings .pi-check { flex-direction: row; align-items: center; gap: var(--_s2); color: var(--_text); }
.pi-actions { display: flex; flex-wrap: wrap; gap: var(--_s2); justify-content: flex-end; margin: 0 0 var(--_s3); }
.pi-settings p { margin: 0 0 var(--_s3); overflow-wrap: anywhere; }
.pi-settings p[data-ok="true"] { color: var(--_accent); }
.pi-settings p[data-ok="false"], .pi-settings p[role="alert"] { color: var(--_danger); }
.pi-settings p small { display: block; }
`;
