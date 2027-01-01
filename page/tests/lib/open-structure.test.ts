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
  it("opens the same RCSB entry as mmCIF when its PDB is missing", async () => {
    const source = parseStructureSourceFromParams(
      new URLSearchParams("?pdb=4v9d"),
    )!;
    const requests: string[] = [];
    const cif = "data_4V9D\n_entry.id 4V9D\n";
    const file = await fetchStructureFile(
      source.url!,
      source.filename,
      async (url) => {
        requests.push(String(url));
        return requests.length === 1
          ? new Response(null, { status: 404 })
          : new Response(cif, {
              headers: { "content-type": "chemical/x-cif" },
            });
      },
    );
    expect(requests).toEqual([
      "https://files.rcsb.org/download/4V9D.pdb",
      "https://files.rcsb.org/download/4V9D.cif",
    ]);
    expect(file.name).toBe("4V9D.cif");
    expect(file.type).toBe("chemical/x-cif");
    expect(await file.text()).toBe(cif);
  });

  for (const link of [
    "https://files.rcsb.org/download/4v9d.pdb",
    "https://files.rcsb.org/download/4V9D.pdb#model-1",
    "https://files.rcsb.org/download/4V9D.pdb?download=1",
  ]) {
    it(`retries a direct RCSB PDB link on 404: ${link}`, async () => {
      for (const source of [
        resolveOpenInput(link)!,
        parseStructureSourceFromParams(new URLSearchParams({ url: link }))!,
      ]) {
        const requests: string[] = [];
        const file = await fetchStructureFile(
          source.url!,
          source.filename,
          async (input) => {
            const url = new URL(String(input));
            requests.push(url.origin + url.pathname.toLowerCase());
            return requests.length === 1
              ? new Response(null, { status: 404 })
              : new Response("data_4V9D\n");
          },
        );
        expect(requests).toEqual([
          "https://files.rcsb.org/download/4v9d.pdb",
          "https://files.rcsb.org/download/4v9d.cif",
        ]);
        expect(file.name.toUpperCase()).toBe("4V9D.CIF");
      }
    });
  }

  it("limits direct link retries to RCSB entry PDB downloads and HTTP 404", async () => {
    for (const [link, status] of [
      ["https://files.rcsb.org/download/4v9d.pdb", 500],
      ["https://files.rcsb.org/download/4v9d.cif", 404],
      ["https://files.rcsb.org/other/4v9d.pdb", 404],
      ["https://files.rcsb.org.example/download/4v9d.pdb", 404],
    ] as const) {
      const { url, filename } = resolveOpenInput(link)!;
      let count = 0;
      await expect(
        fetchStructureFile(url, filename, async () => {
          count++;
          return new Response(null, { status });
        }),
      ).rejects.toThrow(`HTTP ${status}`);
      expect(count).toBe(1);
    }
  });

  it("downloads an ordinary PDB only once from Open structure", async () => {
    const { url, filename } = resolveOpenInput("1crn")!;
    const requests: string[] = [];
    const file = await fetchStructureFile(url, filename, async (input) => {
      requests.push(String(input));
      return new Response("HEADER    CRAMBIN\n");
    });
    expect(file.name).toBe("1CRN.pdb");
    expect(requests).toEqual(["https://files.rcsb.org/download/1CRN.pdb"]);
  });

  it("names the missing entry after both formats return 404", async () => {
    const { url, filename } = resolveOpenInput("https://molvis.dev/?pdb=0xxx")!;
    const requests: string[] = [];
    await expect(
      fetchStructureFile(url, filename, async (input) => {
        requests.push(String(input));
        return new Response(null, { status: 404 });
      }),
    ).rejects.toThrow(/0XXX.*404/);
    expect(requests).toEqual([
      "https://files.rcsb.org/download/0XXX.pdb",
      "https://files.rcsb.org/download/0XXX.cif",
    ]);
  });

  it("does not retry server failures or missing files on other hosts", async () => {
    for (const [url, status] of [
      [rcsbPdbUrl("1CRN"), 500],
      ["https://ex.test/download/1CRN.pdb", 404],
    ] as const) {
      const requests: string[] = [];
      await expect(
        fetchStructureFile(url, "1CRN.pdb", async (input) => {
          requests.push(String(input));
          return new Response(null, { status });
        }),
      ).rejects.toThrow(`HTTP ${status}`);
      expect(requests).toEqual([url]);
    }
  });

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

  it("quotes invalid structure parameters, including empty values", () => {
    for (const [key, value] of [
      ["pdb", "12"],
      ["pdb", ""],
      ["id", "not-an-id"],
      ["url", "ftp://x/y.pdb"],
      ["url", "https://"],
      ["structure", "file:///tmp/a.pdb"],
    ]) {
      const params = new URLSearchParams([[key, value]]);
      expect(() => parseStructureSourceFromParams(params)).toThrow(
        `"${value}"`,
      );
    }
  });

  it("keeps a usable URL when the id is unrelated", () => {
    const params = new URLSearchParams("id=12&url=https://x.test/a.pdb");
    expect(parseStructureSourceFromParams(params)?.url).toBe(
      "https://x.test/a.pdb",
    );
  });

  it("signals shared hand-off", () => {
    expect(
      parseStructureSourceFromParams(new URLSearchParams("shared=1")),
    ).toEqual({ kind: "shared", filename: "shared-structure" });
  });

  it("returns null when empty", () => {
    expect(parseStructureSourceFromParams(new URLSearchParams())).toBeNull();
    expect(
      parseStructureSourceFromParams(new URLSearchParams("theme=dark")),
    ).toBeNull();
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

  it("keeps direct downloads with their own id parameter", () => {
    const url = "https://cdn.example/download?id=12345";
    expect(resolveOpenInput(url)?.url).toBe(url);
  });

  it("reports malformed links pasted into Open instead of downloading the page", () => {
    expect(() => resolveOpenInput("https://molvis.dev/?pdb=12")).toThrow(
      '"12"',
    );
    expect(() =>
      resolveOpenInput("https://molvis.dev/?url=ftp://x/y.pdb"),
    ).toThrow('"ftp://x/y.pdb"');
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
