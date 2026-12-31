import "../setup_wasm";
import { readFileSync } from "node:fs";
import { toDomainUint } from "@molcrafts/molvis-core";
import { describe, expect, it } from "@rstest/core";
import { VORONOI_DOMAIN_ANALYSIS_ID } from "../../src/analysis/analysis_ids";
import { runAnalysis } from "../../src/analysis/dispatch";
import { getAnalysisDefinition } from "../../src/analysis/registry";
import { readFrames } from "../../src/io/reader";
import { Trajectory } from "../../src/system/trajectory";

describe("Voronoi domain analysis", () => {
  for (const label_by of ["mol_id", "type"]) {
    it(`reports the missing ${label_by} and available element on an XYZ frame without a cell`, async () => {
      const definition = getAnalysisDefinition(VORONOI_DOMAIN_ANALYSIS_ID);
      if (!definition) throw new Error("Missing Voronoi domain analysis");
      const [frame] = readFrames("2\nH2\nH 0 0 0\nH 0 0 0.74\n", "h2.xyz");
      const trajectory = new Trajectory([frame]);
      try {
        await expect(
          runAnalysis({ definition, params: { label_by }, trajectory }),
        ).rejects.toThrow(new RegExp(`${label_by}.*element`));
      } finally {
        trajectory.dispose();
      }
    });
  }

  it("surfaces the missing label error when no frame succeeds and keeps valid frames", async () => {
    const definition = getAnalysisDefinition(VORONOI_DOMAIN_ANALYSIS_ID);
    if (!definition) throw new Error("Missing Voronoi domain analysis");
    const cif = readFileSync(
      new URL("../fixtures/si_cod_9011998.cif", import.meta.url),
      "utf8",
    );
    const [silicon] = readFrames(cif, "silicon.cif");
    const trajectory = new Trajectory([silicon]);
    try {
      const params = { label_by: "mol_id" };
      await expect(
        runAnalysis({ definition, params, trajectory }),
      ).rejects.toThrow(/mol_id.*element/);

      const [labeled] = readFrames(cif, "silicon.cif");
      labeled
        .get("atoms")
        .set("mol_id", toDomainUint([0, 0, 0, 0, 1, 1, 1, 1]));
      trajectory.addFrame(labeled);
      const result = await runAnalysis({ definition, params, trajectory });
      expect(result.frameIndices).toEqual([1]);
      expect(result.payload).toMatchObject([
        { value: { count: 2, sizes: [4, 4] } },
      ]);
      expect(result.failures).toHaveLength(1);
      expect(result.failures[0].frameIndex).toBe(0);
      expect(result.failures[0].error.message).toMatch(/mol_id.*element/);
    } finally {
      trajectory.dispose();
    }
  });
});
