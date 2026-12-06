import { TRAJECTORY_WHOLE_FILE_CAP_BYTES } from "@molcrafts/molvis-stage/io/formats";
import { afterEach, describe, expect, it } from "@rstest/core";
import {
  fetchStructureFile,
  filenameFromUrl,
  normalizePdbId,
  originOf,
  parseStructureSourceFromParams,
  rcsbPdbUrl,
  resolveOpenInput,
  stripStructureParamsFromLocation,
} from "../../src/lib/open-structure";
import {
  detectClientPlatform,
  supportsFileHandlers,
  supportsShareTarget,
} from "../../src/lib/platform";
import {
  isWeChatBrowser,
  isWeChatIOS,
  weChatOpenBrowserHint,
} from "../../src/lib/wechat";

describe("normalizePdbId", () => {
  it("accepts classic 4-char accessions", () => {
    expect(normalizePdbId("1crn")).toBe("1CRN");
    expect(normalizePdbId(" 4HHB ")).toBe("4HHB");
  });

  it("rejects non-ids", () => {
    expect(normalizePdbId("")).toBeNull();
    expect(normalizePdbId("protein")).toBeNull();
    expect(normalizePdbId("1cr")).toBeNull();
    expect(normalizePdbId("12abc")).toBeNull();
  });
});

describe("rcsbPdbUrl", () => {
  it("builds the download URL", () => {
    expect(rcsbPdbUrl("1crn")).toBe("https://files.rcsb.org/download/1CRN.pdb");
  });
});

describe("fetchStructureFile", () => {
  it("refuses a huge trajectory when Content-Length is announced", async () => {
    const fetchImpl = (async () =>
      new Response(null, {
        status: 200,
        headers: {
          "content-length": String(TRAJECTORY_WHOLE_FILE_CAP_BYTES),
        },
      })) as typeof fetch;
    await expect(
      fetchStructureFile("https://ex.test/run.dcd", "run.dcd", fetchImpl),
    ).rejects.toThrow(/buffer|memory/i);
  });

  it("downloads a small structure", async () => {
    const fetchImpl = (async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "chemical/x-xyz" },
      })) as typeof fetch;
    const file = await fetchStructureFile(
      "https://ex.test/tiny.xyz",
      "tiny.xyz",
      fetchImpl,
    );
    expect(file.name).toBe("tiny.xyz");
    expect(file.size).toBe(3);
    // A project saves what was opened from here by its URL.
    expect(originOf(file)).toEqual({
      kind: "url",
      location: "https://ex.test/tiny.xyz",
    });
    expect(originOf(new File([], "dropped.xyz"))).toBeUndefined();
  });
});

describe("filenameFromUrl", () => {
  it("takes the last path segment", () => {
    expect(filenameFromUrl("https://example.com/data/aspirin.sdf?x=1")).toBe(
      "aspirin.sdf",
    );
  });

  it("falls back when the path has no extension", () => {
    expect(filenameFromUrl("https://example.com/download")).toBe(
      "structure.pdb",
    );
  });
});

describe("parseStructureSourceFromParams", () => {
  it("prefers pdb over url", () => {
    const params = new URLSearchParams("pdb=1crn&url=https://x.test/a.pdb");
    expect(parseStructureSourceFromParams(params)).toEqual({
      kind: "pdb",
      filename: "1CRN.pdb",
      url: "https://files.rcsb.org/download/1CRN.pdb",
    });
  });

  it("parses absolute structure URLs", () => {
    const params = new URLSearchParams(
      "url=https://cdn.example/mols/water.xyz",
    );
    expect(parseStructureSourceFromParams(params)).toEqual({
      kind: "url",
      filename: "water.xyz",
      url: "https://cdn.example/mols/water.xyz",
    });
  });

  it("ignores non-http urls", () => {
    const params = new URLSearchParams("url=file:///tmp/a.pdb");
    expect(parseStructureSourceFromParams(params)).toBeNull();
  });

  it("signals shared hand-off", () => {
    expect(
      parseStructureSourceFromParams(new URLSearchParams("shared=1")),
    ).toEqual({ kind: "shared", filename: "shared-structure" });
  });

  it("returns null when empty", () => {
    expect(parseStructureSourceFromParams(new URLSearchParams())).toBeNull();
  });
});

describe("stripStructureParamsFromLocation", () => {
  afterEach(() => {
    // no global pollution
  });

  it("removes open keys and keeps mount opts", () => {
    let replaced = "";
    stripStructureParamsFromLocation(
      "?pdb=1CRN&ws_url=ws://x&theme=dark&shared=1",
      (url) => {
        replaced = url;
      },
    );
    // pathname is empty in node — only query matters for the test double
    expect(replaced.includes("pdb=")).toBe(false);
    expect(replaced.includes("shared=")).toBe(false);
    expect(replaced.includes("ws_url=")).toBe(true);
    expect(replaced.includes("theme=dark")).toBe(true);
  });
});

describe("resolveOpenInput", () => {
  it("resolves pdb ids and bare file URLs", () => {
    expect(resolveOpenInput("1crn")).toEqual({
      filename: "1CRN.pdb",
      url: "https://files.rcsb.org/download/1CRN.pdb",
    });
    expect(resolveOpenInput("https://cdn.example/a.xyz")).toEqual({
      filename: "a.xyz",
      url: "https://cdn.example/a.xyz",
    });
  });

  it("resolves a page URL that already carries pdb=", () => {
    const resolved = resolveOpenInput(
      "https://molvis.dev/app/?pdb=4hhb&theme=dark",
    );
    expect(resolved).toEqual({
      filename: "4HHB.pdb",
      url: "https://files.rcsb.org/download/4HHB.pdb",
    });
  });

  it("rejects junk", () => {
    expect(resolveOpenInput("")).toBeNull();
    expect(resolveOpenInput("not-a-pdb")).toBeNull();
  });
});

describe("platform helpers", () => {
  const ios =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15";
  const android =
    "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0.0.0";
  const desktop =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0";

  it("detects platforms", () => {
    expect(detectClientPlatform(ios)).toBe("ios");
    expect(detectClientPlatform(android)).toBe("android");
    expect(detectClientPlatform(desktop)).toBe("desktop");
  });

  it("gates file handlers and share target correctly", () => {
    expect(supportsFileHandlers("desktop")).toBe(true);
    expect(supportsFileHandlers("ios")).toBe(false);
    expect(supportsShareTarget("android")).toBe(true);
    expect(supportsShareTarget("ios")).toBe(false);
  });
});

describe("wechat helpers", () => {
  const wxAndroid =
    "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 MicroMessenger/8.0.0";
  const wxIOS =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) MicroMessenger/8.0.0";
  const chrome =
    "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120.0.0.0";

  it("detects WeChat UA", () => {
    expect(isWeChatBrowser(wxAndroid)).toBe(true);
    expect(isWeChatBrowser(wxIOS)).toBe(true);
    expect(isWeChatBrowser(chrome)).toBe(false);
  });

  it("detects iOS WeChat", () => {
    expect(isWeChatIOS(wxIOS)).toBe(true);
    expect(isWeChatIOS(wxAndroid)).toBe(false);
  });

  it("returns a non-empty open-browser hint", () => {
    expect(weChatOpenBrowserHint(wxAndroid).length).toBeGreaterThan(10);
    expect(weChatOpenBrowserHint(wxIOS)).toMatch(/Safari/);
  });
});
