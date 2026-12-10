import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";

const mime = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

/**
 * Serve a built example from `root` on a loopback port. `routes` maps a path
 * to `{ file, headers }` or `{ body, headers }`, for pages that need a header
 * of their own or do not exist on disk.
 */
export async function serveStatic(root, routes = {}) {
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, "http://localhost").pathname;
      const route = routes[path];
      if (route?.body !== undefined) {
        res.writeHead(200, {
          "Content-Type": "text/html",
          ...route.headers,
        });
        res.end(route.body);
        return;
      }
      const name = route?.file ?? (path === "/" ? "/index.html" : path);
      const file = resolve(root, `.${name}`);
      assert.ok(file.startsWith(root + sep));
      const bytes = await readFile(file);
      res.writeHead(200, {
        "Content-Type": mime[extname(file)] || "application/octet-stream",
        ...route?.headers,
      });
      res.end(bytes);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((ok, fail) =>
    server.once("error", fail).listen(0, "127.0.0.1", ok),
  );
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => server.close(),
  };
}
