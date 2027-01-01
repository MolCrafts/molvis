import type { Molvis } from "@molcrafts/molvis-stage";
import { loadFileContent, loadMrecSource } from "@molcrafts/molvis-stage/io";
import { listFileFormats } from "@molcrafts/molvis-stage/io/formats";
import { afterEach, expect, it, rstest } from "@rstest/core";
import { loadResolvedSource, resolveSource } from "../src/viewer_source";

rstest.mock("@molcrafts/molvis-stage/io", () => ({
  loadFileContent: rstest.fn(),
  loadMrecSource: rstest.fn(),
}));

const base = "https://example.test/models/";
const signal = new AbortController().signal;

afterEach(() => {
  rstest.unstubAllGlobals();
  rstest.clearAllMocks();
});

it.each([
  ["mol", "sdf"],
  ["lammpstrj", "lammps-dump"],
  ["extxyz", "xyz"],
  ["PDB", "pdb"],
])(
  "uses format=%s in preference to the URL extension",
  async (format, expected) => {
    rstest.stubGlobal("fetch", async () => new Response("data"));
    const source = await resolveSource(
      { src: "file.cif", format },
      signal,
      base,
    );
    expect(source).toEqual({
      filename: "file.cif",
      content: "data",
      format: expected,
    });
  },
);

it("keeps every canonical format ID and its payload type", async () => {
  rstest.stubGlobal("fetch", async () => new Response("A"));
  for (const { format, payload } of listFileFormats()) {
    const source = await resolveSource(
      { src: "download", format },
      signal,
      base,
    );
    expect(source).toEqual({
      filename: "download",
      format,
      content: payload === "binary" ? Uint8Array.of(65) : "A",
    });
  }
});

it("reports the unknown name and accepted IDs and aliases before fetching", async () => {
  const fetch = rstest.fn();
  rstest.stubGlobal("fetch", fetch);
  const unknown = resolveSource(
    { src: "ok.pdb", format: "NoSuchFormat" },
    signal,
    base,
  );
  for (const name of [
    "NoSuchFormat",
    "pdb",
    "extxyz",
    "lammps-dump",
    "lammpstrj",
    "mol",
  ]) {
    await expect(unknown).rejects.toThrow(new RegExp(`\\b${name}\\b`));
  }
  await expect(
    resolveSource({ src: "download?file=ok.pdb" }, signal, base),
  ).rejects.toThrow(/download.*format explicitly/);
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ["a%20b.xyz?key=1", "a b.xyz"],
  ["100%.xyz", "100%.xyz"],
])("infers XYZ from %s", async (src, filename) => {
  rstest.stubGlobal("fetch", async () => new Response("text"));
  expect(await resolveSource({ src }, signal, base)).toEqual({
    filename,
    format: "xyz",
    content: "text",
  });
});

it.each(["run.mrec.zip", "run.mrec.zip?key=x#part"])(
  "passes the original bytes of %s to the record loader",
  async (src) => {
    const bytes = Uint8Array.of(80, 75, 0, 255);
    const fetch = rstest.fn(async () => new Response(bytes));
    rstest.stubGlobal("fetch", fetch);
    const source = await resolveSource({ src }, signal, base);
    expect(fetch).toHaveBeenCalledWith(new URL(src, base), { signal });
    const app = {} as Molvis;
    await loadResolvedSource(app, source);
    expect(loadMrecSource).toHaveBeenCalledWith(
      app,
      { kind: "zip", blob: expect.any(Blob) },
      "run.mrec.zip",
    );
    const [, input] = rstest.mocked(loadMrecSource).mock.calls[0];
    if (!("kind" in input) || input.kind !== "zip")
      throw new Error("Expected zip");
    expect(new Uint8Array(await input.blob.arrayBuffer())).toEqual(bytes);
    expect(loadFileContent).not.toHaveBeenCalled();
  },
);
