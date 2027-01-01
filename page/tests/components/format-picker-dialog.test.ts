import { gzipSync } from "node:zlib";
import type { Molvis } from "@molcrafts/molvis-stage";
import {
  loadFileContent,
  loadMrecSource,
  STREAMING_FILE_THRESHOLD_BYTES,
} from "@molcrafts/molvis-stage/io";
import * as formats from "@molcrafts/molvis-stage/io/formats" with {
  rstest: "importActual",
};
import { describe, expect, it, rstest } from "@rstest/core";
import { loadFileSmart } from "../../src/components/format-picker-dialog";
import { fetchStructureFile } from "../../src/lib/open-structure";

rstest.mock("@molcrafts/molvis-stage/io", () => ({
  ...formats,
  loadFileContent: rstest.fn(),
  loadMrecSource: rstest.fn(),
}));

describe("loadFileSmart", () => {
  const app = {} as Molvis;
  const bytes = Uint8Array.from(gzipSync("1\natom\nHe 1 2 3\n"));

  it("passes downloaded gzip text as bytes even above the range threshold", async () => {
    const file = await fetchStructureFile(
      "https://ex.test/run.xyz.gz",
      "run.xyz.gz",
      async () => new Response(bytes),
    );
    Object.defineProperty(file, "size", {
      value: STREAMING_FILE_THRESHOLD_BYTES,
    });
    const pick = rstest.fn();
    await loadFileSmart(app, file, pick, "augment");
    expect(pick).not.toHaveBeenCalled();
    expect(loadFileContent).toHaveBeenCalledWith(
      app,
      bytes,
      file.name,
      "xyz",
      "augment",
      undefined,
    );
  });

  it("passes the chosen format and original bytes for an unknown gzip name", async () => {
    const file = new File([bytes], "run.gz");
    await loadFileSmart(app, file, async () => "xyz");
    expect(loadFileContent).toHaveBeenCalledWith(
      app,
      bytes,
      file.name,
      "xyz",
      "replace",
      undefined,
    );
  });

  it("still hands packed records to the mrec reader", async () => {
    const file = new File(["packed"], "growth.mrec.zip");
    await loadFileSmart(app, file, async () => null);
    expect(loadMrecSource).toHaveBeenCalledWith(
      app,
      { kind: "zip", blob: file },
      file.name,
      "replace",
      undefined,
      undefined,
    );
  });
});
