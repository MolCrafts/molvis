/**
 * Host half of `@molcrafts/dsh-molvis`: serve the MolVis viewer's files and
 * register the `molvis_open` tool (`./tool.mjs`).
 *
 * The viewer runs in an iframe of the DSH page, so its scripts, WASM and
 * workers must be ordinary same-origin URLs. They are registered as exact GET
 * routes on DSH Connection (`/api/molvis/viewer/...`), which puts them behind
 * the same browser authentication as every other `/api` request.
 *
 * This file imports Node only. It reads two DSH services, `connection` and
 * `tools`, and nothing from any other bundle.
 */
import { createHash } from "node:crypto";
import { openAsBlob, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { molvisOpenTool } from "./tool.mjs";

export const name = "molvis";

/** Route prefix below DSH Connection's `/api` channel. */
export const ROUTE_BASE = "/api/molvis/viewer";

const VIEWER_ROOT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "viewer",
);

/** What DSH Connection accepts as one segment of an exact route. */
const ROUTE_SEGMENT = /^[A-Za-z0-9_$.-]+$/;

const TYPES = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

/**
 * The page inside the iframe. It may load code from this origin only, so a
 * structure file cannot make the viewer fetch or post anywhere else.
 */
const FRAME_POLICY = [
  "default-src 'self' blob: data:",
  "script-src 'self' blob: 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "frame-ancestors 'self'",
].join("; ");

function typeOf(file) {
  const dot = file.lastIndexOf(".");
  return (
    TYPES[dot === -1 ? "" : file.slice(dot).toLowerCase()] ??
    "application/octet-stream"
  );
}

function filesUnder(root, directory = root) {
  const found = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...filesUnder(root, path));
    else if (entry.isFile())
      found.push({
        path,
        name: relative(root, path).split(sep).join("/"),
        size: statSync(path).size,
        mtimeMs: statSync(path).mtimeMs,
      });
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

function indexHtml(revision) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MolVis</title>
<style>
html, body { height: 100%; margin: 0; overflow: hidden; background: transparent; }
molvis-viewer { display: block; width: 100%; height: 100%; }
</style>
</head>
<body>
<script type="module" src="./${revision}/host.js"></script>
</body>
</html>
`;
}

/**
 * The routes that serve one viewer directory.
 *
 * `index.html` is not cached and names every other file under a revision
 * segment, so those files are cached for good and a new viewer build gets new
 * URLs.
 *
 * @param root - directory holding `host.js` and `dist/main.js`.
 * @returns the revision and one exact route per file.
 */
export function viewerRoutes(root = VIEWER_ROOT) {
  const files = filesUnder(root).filter((file) => file.name !== "index.html");
  if (!files.some((file) => file.name === "dist/main.js")) {
    throw new Error(
      `molvis: the viewer build is missing from ${join(root, "dist")}; run \`npm run vendor\` in @molcrafts/dsh-molvis`,
    );
  }
  const unroutable = files.filter((file) =>
    file.name
      .split("/")
      .some(
        (segment) =>
          segment === "." || segment === ".." || !ROUTE_SEGMENT.test(segment),
      ),
  );
  if (unroutable.length > 0) {
    throw new Error(
      `molvis: DSH cannot route ${unroutable.map((file) => file.name).join(", ")}; run \`npm run vendor\` again`,
    );
  }
  const hash = createHash("sha256");
  for (const file of files)
    hash.update(`${file.name}\0${file.size}\0${file.mtimeMs}\n`);
  const revision = hash.digest("hex").slice(0, 12);
  const html = indexHtml(revision);

  const route = (path, respond) => ({
    path,
    methods: ["GET", "HEAD"],
    requestBody: "buffered",
    fetch: async (request) => respond(request.method === "HEAD"),
  });

  const routes = [
    route(
      `${ROUTE_BASE}/index.html`,
      (head) =>
        new Response(head ? null : html, {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Length": String(Buffer.byteLength(html)),
            "Cache-Control": "no-cache",
            "Content-Security-Policy": FRAME_POLICY,
            "X-Content-Type-Options": "nosniff",
          },
        }),
    ),
  ];
  for (const file of files) {
    const type = typeOf(file.name);
    routes.push(
      route(
        `${ROUTE_BASE}/${revision}/${file.name}`,
        async (head) =>
          new Response(head ? null : await openAsBlob(file.path, { type }), {
            headers: {
              "Content-Type": type,
              "Content-Length": String(file.size),
              "Cache-Control": "private, max-age=31536000, immutable",
              "X-Content-Type-Options": "nosniff",
            },
          }),
      ),
    );
  }
  return { revision, routes };
}

/**
 * Register the viewer's routes while DSH Connection is present, and the
 * `molvis_open` tool while DSH's tool registry is.
 * @param ctx - the Cordis context of this plugin's row.
 */
export function apply(ctx) {
  const { routes } = viewerRoutes();
  ctx.inject(["connection"], (web) => {
    for (const route of routes)
      web.effect(
        () => web.connection.fetch.register(route),
        `molvis: ${route.path}`,
      );
  });
  ctx.inject(["tools"], (host) => {
    host.effect(() => {
      const dispose = host.tools.register(molvisOpenTool);
      return () => dispose?.();
    }, "molvis: molvis_open");
  });
}
