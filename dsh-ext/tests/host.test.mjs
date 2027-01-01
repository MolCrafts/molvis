import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { apply, name, ROUTE_BASE, viewerRoutes } from "../src/index.mjs";
import { molvisOpenTool } from "../src/tool.mjs";

function viewerDir(files) {
  const root = mkdtempSync(join(tmpdir(), "dsh-molvis-test-"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

const BUILD = {
  "host.js": "host",
  "dist/main.js": "main",
  "dist/1-runtime.js": "runtime",
  "dist/static/wasm/a.module.wasm": "wasm!",
};
const get = (routes, path) => routes.find((route) => route.path === path);
const request = (path, method = "GET") =>
  new Request(`http://dsh.invalid${path}`, { method });

test("serves index.html uncached and every other file under a revision", async (t) => {
  const root = viewerDir(BUILD);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { revision, routes } = viewerRoutes(root);

  assert.match(revision, /^[0-9a-f]{12}$/);
  assert.deepEqual(
    routes.map((route) => route.path).sort(),
    [
      `${ROUTE_BASE}/${revision}/host.js`,
      `${ROUTE_BASE}/${revision}/dist/1-runtime.js`,
      `${ROUTE_BASE}/${revision}/dist/main.js`,
      `${ROUTE_BASE}/${revision}/dist/static/wasm/a.module.wasm`,
      `${ROUTE_BASE}/index.html`,
    ].sort(),
  );
  for (const route of routes)
    assert.deepEqual(
      [route.methods, route.requestBody],
      [["GET", "HEAD"], "buffered"],
    );

  const index = await get(routes, `${ROUTE_BASE}/index.html`).fetch(
    request(`${ROUTE_BASE}/index.html`),
  );
  assert.equal(index.headers.get("Cache-Control"), "no-cache");
  assert.match(
    index.headers.get("Content-Security-Policy"),
    /default-src 'self'/,
  );
  assert.match(
    await index.text(),
    new RegExp(`src="\\./${revision}/host\\.js"`),
  );

  const wasmPath = `${ROUTE_BASE}/${revision}/dist/static/wasm/a.module.wasm`;
  const wasm = await get(routes, wasmPath).fetch(request(wasmPath));
  assert.equal(wasm.headers.get("Content-Type"), "application/wasm");
  assert.equal(wasm.headers.get("Content-Length"), "5");
  assert.match(wasm.headers.get("Cache-Control"), /immutable/);
  assert.equal(await wasm.text(), "wasm!");

  const head = await get(routes, wasmPath).fetch(request(wasmPath, "HEAD"));
  assert.equal(head.headers.get("Content-Length"), "5");
  assert.equal(await head.text(), "");
});

test("a changed build gets a new revision", (t) => {
  const root = viewerDir(BUILD);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const before = viewerRoutes(root).revision;
  writeFileSync(join(root, "dist/main.js"), "a longer main");
  assert.notEqual(viewerRoutes(root).revision, before);
});

test("refuses to start without the viewer build", (t) => {
  const root = viewerDir({ "host.js": "host" });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(() => viewerRoutes(root), /npm run vendor/);
});

test("refuses a file name DSH Connection cannot route", (t) => {
  const root = viewerDir({ ...BUILD, "dist/1~lib.js": "chunk" });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(() => viewerRoutes(root), /cannot route dist\/1~lib\.js/);
});

test("registers its routes on DSH Connection and its tool on DSH tools", () => {
  const routes = [];
  const tools = [];
  const asked = [];
  let disposed = 0;
  const cleanups = [];
  const host = {
    connection: {
      fetch: {
        register: (route) => {
          routes.push(route.path);
          return () => {};
        },
      },
    },
    tools: {
      register: (tool) => {
        tools.push(tool);
        return () => {
          disposed += 1;
        };
      },
    },
    effect: (execute) => {
      cleanups.push(execute());
    },
  };
  apply({
    inject: (services, callback) => {
      asked.push(...services);
      callback(host);
    },
  });
  assert.equal(name, "molvis");
  assert.deepEqual(asked, ["connection", "tools"]);
  assert.ok(routes.includes(`${ROUTE_BASE}/index.html`));
  assert.ok(routes.every((path) => path.startsWith(`${ROUTE_BASE}/`)));
  assert.deepEqual(tools, [molvisOpenTool]);
  for (const cleanup of cleanups) cleanup();
  assert.equal(disposed, 1, "leaving the row unregisters the tool");
});
