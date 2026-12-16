import { existsSync } from "node:fs";

/**
 * A locally installed Chromium-based browser: CHROMIUM_PATH, or the usual
 * places of Chromium, Chrome and Edge on Linux, macOS and Windows.
 */
export function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const candidates =
    {
      linux: [
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/usr/bin/google-chrome",
      ],
      darwin: [
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      ],
      win32: [
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      ],
    }[process.platform] ?? [];
  const found = candidates.find((path) => existsSync(path));
  if (!found)
    throw new Error(
      "No Chromium-based browser found. Set CHROMIUM_PATH to its executable.",
    );
  return found;
}
