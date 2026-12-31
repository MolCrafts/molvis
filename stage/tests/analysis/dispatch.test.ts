import { expect, it } from "@rstest/core";
import "../setup_wasm";
import { MSD_ANALYSIS_ID } from "../../src/analysis/analysis_ids";
import { runAnalysis } from "../../src/analysis/dispatch";
import { getAnalysisDefinition } from "../../src/analysis/registry";
import { loadTextTrajectory } from "../../src/io/reader";

it("computes selected-atom MSD on dump frames 0 and 2, skipping duplicate ID 2 in frame 1", async () => {
  const dump = [
    "1 1 0 0 0\n2 1 1 0 0",
    "2 1 9 0 0\n2 1 2 0 0",
    "2 1 4 0 0\n1 1 0 0 0",
  ]
    .map(
      (rows, step) => `ITEM: TIMESTEP
${step}
ITEM: NUMBER OF ATOMS
2
ITEM: BOX BOUNDS pp pp pp
0 10
0 10
0 10
ITEM: ATOMS id type x y z
${rows}
`,
    )
    .join("");
  const definition = getAnalysisDefinition(MSD_ANALYSIS_ID);
  if (!definition) throw new Error("MSD missing from the catalog");
  const { trajectory, dispose } = loadTextTrajectory(dump, "argon.dump");
  try {
    const result = await runAnalysis({
      trajectory,
      definition,
      params: {},
      selection: { kind: "indices", indices: [1] },
    });
    expect(result.frameIndices).toEqual([0, 2]);
    expect(result.payload).toMatchObject([{ mean: 0 }, { mean: 9 }]);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0].frameIndex).toBe(1);
    expect(result.failures[0].error.message).toMatch(/ambiguous.*2.*frame 1/i);
  } finally {
    dispose();
  }
});
