import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";

// Packed mrec uses a worker in browsers. If the bundler leaves a relative
// trajectory worker URL intact, it must resolve inside the viewer package.
const dist = new URL("../dist/", import.meta.url);
const workerUrl =
  /new Worker\(\s*new URL\(\s*["'](\.\.?\/[^"']*trajectory[^"']*)["']\s*,\s*import\.meta\.url\s*\)/g;
for (const file of readdirSync(dist, { recursive: true })) {
  if (!file.endsWith(".js")) continue;
  const chunk = new URL(file, dist);
  for (const [, path] of readFileSync(chunk, "utf8").matchAll(workerUrl)) {
    const url = new URL(path, chunk);
    const worker = statSync(url, { throwIfNoEntry: false });
    assert.ok(
      url.href.startsWith(dist.href) && worker?.isFile() && worker.size > 0,
      `${file} requests ${path} for packed mrec, but the worker is missing from dist`,
    );
  }
}
