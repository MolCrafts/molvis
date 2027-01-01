import "../setup_wasm";
import { readFileSync } from "node:fs";
import { toDomainUint } from "@molcrafts/molvis-core";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import {
  MSD_ANALYSIS_ID,
  VORONOI_DOMAIN_ANALYSIS_ID,
} from "../../src/analysis/analysis_ids";
import { runAnalysis } from "../../src/analysis/dispatch";
import { getAnalysisDefinition } from "../../src/analysis/registry";
import { loadTextTrajectory, readFrames } from "../../src/io/reader";
import { Trajectory } from "../../src/system/trajectory";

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

function velocityFrame(ids: bigint[]): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("id", BigUint64Array.from(ids));
  atoms.set("vx", Float64Array.of(1, 2, 3));
  atoms.set("vy", new Float64Array(3));
  atoms.set("vz", new Float64Array(3));
  frame.set("atoms", atoms);
  return frame;
}

for (const id of ["transport.vacf", "spectroscopy.power_spectrum"]) {
  const unique = [1n, 2n, 1n];
  const reordered = [2n, 1n, 1n];
  const duplicate = [2n, 2n, 1n];

  async function analyze(rows: bigint[][]) {
    const definition = getAnalysisDefinition(id);
    if (!definition) throw new Error(`${id} missing from the catalog`);
    const trajectory = new Trajectory(rows.map(velocityFrame));
    try {
      return await runAnalysis({
        trajectory,
        definition,
        params: { max_lag: 2, dt: 1 },
        selection: { kind: "indices", indices: [1] },
      });
    } finally {
      trajectory.dispose();
    }
  }

  it(`${id} accepts a unique selected ID even when other IDs repeat`, async () => {
    const valid = await analyze([unique, reordered, unique, reordered]);
    expect(valid.frameIndices).toEqual([0, 1, 2, 3]);
    expect(valid.failures).toEqual([]);
  });

  it(`${id} reports a duplicate selected ID in the reference before computing on empty input`, async () => {
    await expect(
      analyze([duplicate, reordered, unique, reordered]),
    ).rejects.toThrow(/ambiguous.*2.*reference frame 0/i);
  });

  it(`${id} reports the first later duplicate selected ID even with too few usable frames`, async () => {
    await expect(
      analyze([unique, reordered, duplicate, unique]),
    ).rejects.toThrow(/ambiguous.*2.*frame 2/i);
    await expect(
      analyze([unique, duplicate, duplicate, duplicate]),
    ).rejects.toThrow(/ambiguous.*2.*frame 1/i);
  });
}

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
