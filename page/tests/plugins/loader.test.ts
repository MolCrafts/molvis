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

  it.each([
    '/*\nimport "./unused.js"; import "react";\n*/',
    '// Example: import "react"; import "./unused.js";',
    'const help = `\nimport "./unused.js"; import "react";\n`;',
    `const help = 'import "./unused.js"; import "react";';`,
  ])("ignores side-effect imports in example text: %s", async (example) => {
    const { source, requests } = serve({
      "/plugin.js": `${example}
        import { ready } from "./setup.js";
        import React from "react";`,
      "/setup.js": "export const ready = true;",
    });
    const main = await source(await rewriteModuleGraph(entry));
    expect(requests).toEqual(["/plugin.js", "/setup.js"]);
    expect(main).toContain(example);
    expect(main.match(/from ["']blob:/g)).toHaveLength(2);
  });

  it("rewrites imports between separate block comments", async () => {
    const { source, requests } = serve({
      "/plugin.js": `import /* host */ React from "react";
        import "./setup.js";
        import /* extensions */ "./extensions.js";`,
      "/setup.js": "export {};",
      "/extensions.js": "export {};",
    });
    const main = await source(await rewriteModuleGraph(entry));
    expect(requests.sort()).toEqual([
      "/extensions.js",
      "/plugin.js",
      "/setup.js",
    ]);
    expect(main).toMatch(/React from ["']blob:/);
    expect(main.match(/["']blob:/g)).toHaveLength(3);
  });

  it("resolves a side-effect path containing the other quote", async () => {
    const { source, requests } = serve({
      "/plugin.js": `import "./O'Brien.js"; import './a"b.js';`,
      "/O'Brien.js": "export {};",
      "/a%22b.js": "export {};",
    });
    const main = await source(await rewriteModuleGraph(entry));
    expect(requests.sort()).toEqual(["/O'Brien.js", "/a%22b.js", "/plugin.js"]);
    expect(main.match(/import ["']blob:/g)).toHaveLength(2);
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
