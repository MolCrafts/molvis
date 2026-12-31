import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import {
  releasePluginModuleGraph,
  rewriteModuleGraph,
} from "../../src/plugins/loader";

rstest.mock("../../src/plugins/host_shared", () => ({
  getPluginHostModules: async () => ({ react: { version: "test" } }),
}));

const entry = "https://plugins.test/plugin.js";

function serve(files: Record<string, string>) {
  const requests: string[] = [];
  const blobs = new Map<string, Blob>();
  rstest.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname;
    requests.push(path);
    return path in files
      ? new Response(files[path])
      : new Response(null, { status: 404 });
  });
  rstest.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    const url = `blob:test/${crypto.randomUUID()}`;
    blobs.set(url, blob as Blob);
    return url;
  });
  return {
    requests,
    async source(url: string) {
      const blob = blobs.get(url);
      if (!blob) throw new Error(`Unknown blob ${url}`);
      return blob.text();
    },
  };
}

afterEach(() => {
  releasePluginModuleGraph(entry);
  rstest.restoreAllMocks();
});

describe("rewriteModuleGraph", () => {
  it("reports the cycle instead of waiting for its own rewrite", async () => {
    serve({
      "/plugin.js": 'export * from "./a.js"',
      "/a.js": 'export * from "./b.js"',
      "/b.js": 'export * from "./dir/../a.js"',
    });
    await expect(rewriteModuleGraph(entry)).rejects.toThrow(
      /cycle.*a\.js.*b\.js.*a\.js/i,
    );
  });

  it("detects a cycle even when both chunks started in parallel", async () => {
    serve({
      "/plugin.js": 'import "./a.js"; import "./b.js"',
      "/a.js": 'import "./b.js"',
      "/b.js": 'import "./a.js"',
    });
    await expect(rewriteModuleGraph(entry)).rejects.toThrow(/cycle/i);
  });

  it("links side-effect imports to relative chunks and host modules", async () => {
    const { source, requests } = serve({
      "/plugin.js": `import'./setup.js'; import "react";
        const react = import(/* webpackIgnore: true */ "react");`,
      "/setup.js": "export const ready = true;",
    });
    const main = await source(await rewriteModuleGraph(entry));
    expect(requests).toEqual(["/plugin.js", "/setup.js"]);
    const setup = main.match(/import'(blob:[^']+)'/)?.[1];
    expect(await source(setup!)).toContain("export const ready = true;");
    const react = main.match(/import "(blob:[^"]+)"/)?.[1];
    expect(react).toBeDefined();
    expect(react).not.toBe(setup);
    expect(main).toContain(`import(/* webpackIgnore: true */ "${react}")`);
  });

  it("leaves commented examples and quoted import text alone", async () => {
    const { source, requests } = serve({
      "/plugin.js": `// import "./unused.js"
        const example = 'import "react"';`,
    });
    const main = await source(await rewriteModuleGraph(entry));
    expect(requests).toEqual(["/plugin.js"]);
    expect(main).toContain(`'import "react"'`);
  });

  it("fetches a shared chunk once and links both parents to it", async () => {
    const { source, requests } = serve({
      "/plugin.js": 'export * from "./a.js"; export * from "./sub/b.js"',
      "/a.js": 'export { a } from "./common.js"',
      "/sub/b.js": 'export { b } from "../common.js"',
      "/common.js": "export const a = 1, b = 2;",
    });
    const main = await source(await rewriteModuleGraph(entry));
    expect(requests.filter((path) => path === "/common.js")).toHaveLength(1);
    const parents = [...main.matchAll(/from "(blob:[^"]+)"/g)];
    expect(parents).toHaveLength(2);
    const first = await source(parents[0][1]);
    const shared = first.match(/from "(blob:[^"]+)"/)?.[1];
    expect(await source(shared!)).toContain("export const a = 1, b = 2;");
    expect(await source(parents[1][1])).toContain(
      `export { b } from "${shared}"`,
    );
  });

  it("reports the missing chunk URL and retries the same entry", async () => {
    const files: Record<string, string> = {
      "/plugin.js": 'export * from "./missing.js"',
    };
    const { requests } = serve(files);
    await expect(rewriteModuleGraph(entry)).rejects.toThrow(
      "https://plugins.test/missing.js: HTTP 404",
    );
    files["/missing.js"] = "export const ready = true;";
    await expect(rewriteModuleGraph(entry)).resolves.toMatch(/^blob:/);
    expect(requests).toEqual([
      "/plugin.js",
      "/missing.js",
      "/plugin.js",
      "/missing.js",
    ]);
  });
});
