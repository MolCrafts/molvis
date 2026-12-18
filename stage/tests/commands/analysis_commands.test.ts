import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import {
  MSD_ANALYSIS_ID,
  RDF_ANALYSIS_ID,
} from "../../src/analysis/analysis_ids";
import type { MolvisApp } from "../../src/app";
import { FileDataSource } from "../../src/pipeline/data_source";
import { MolecularScene } from "../../src/scene/molecular_scene";
import { Trajectory } from "../../src/system/trajectory";
import { RPCRouter } from "../../src/transport/rpc/router";
import { services } from "../scene/scene_fixture";

/** Two argon atoms `separation` Å apart along x plus one far O, in a 20 Å periodic cube. */
function pairFrame(separation: number): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", Float64Array.from([0, separation, 8]));
  atoms.set("y", Float64Array.from([0, 0, 0]));
  atoms.set("z", Float64Array.from([0, 0, 0]));
  atoms.set("element", ["Ar", "Ar", "O"]);
  frame.set("atoms", atoms);
  frame.box = new Box(
    Cell.lengths(new Float64Array([20, 20, 20])),
    new Float64Array(3),
    [true, true, true],
  );
  return frame;
}

/** An app over a two-frame scene: the pair at 1.05 Å, then at 2.05 Å. */
async function twoFrameApp(): Promise<MolvisApp> {
  const scene = new MolecularScene(services());
  const primary = await scene.load(
    "m",
    new FileDataSource(new Trajectory([pairFrame(1.05), pairFrame(2.05)])),
  );
  return { primary } as unknown as MolvisApp;
}

async function call(app: MolvisApp, method: string, params?: unknown) {
  const reply = await new RPCRouter(app).execute({
    jsonrpc: "2.0",
    id: 1,
    method,
    params,
  });
  return reply.content;
}

type RunReply = {
  id: string;
  resultKind: string;
  frameIndices: number[];
  perFrame: boolean;
  payload: Array<{ frameIndex: number; value: Record<string, unknown> }>;
  failures: unknown[];
};

describe("analysis.list", () => {
  it("lists the catalog with params and availability on the scene", async () => {
    const app = await twoFrameApp();
    const content = await call(app, "analysis.list");
    const { analyses } = content.result as {
      analyses: Array<Record<string, unknown>>;
    };
    const rdf = analyses.find((a) => a.id === RDF_ANALYSIS_ID);
    expect(rdf).toMatchObject({
      inputKind: "frame",
      resultKind: "lineSeries",
      available: true,
    });
    expect(
      (rdf?.params as Array<{ key: string }> | undefined)?.map((p) => p.key),
    ).toEqual(expect.arrayContaining(["n_bins", "r_max"]));
    // No velocity columns: the VACF names what it misses.
    const vacf = analyses.find((a) => a.id === "transport.vacf");
    expect(vacf?.available).toBe(false);
    expect(String(vacf?.reason)).toContain("vx");
  });
});

describe("analysis.run", () => {
  it("runs a per-frame RDF over every frame, JSON-safe", async () => {
    const app = await twoFrameApp();
    const content = await call(app, "analysis.run", {
      id: RDF_ANALYSIS_ID,
      params: { n_bins: 50, r_max: 5 },
    });
    expect(content.error).toBeUndefined();
    const reply = content.result as RunReply;
    expect(reply).toMatchObject({
      id: RDF_ANALYSIS_ID,
      resultKind: "lineSeries",
      frameIndices: [0, 1],
      perFrame: true,
      failures: [],
    });
    const centers = reply.payload[0].value.bin_centers as number[];
    expect(Array.isArray(centers)).toBe(true);
    expect(centers).toHaveLength(50);
    // Survives the wire unchanged.
    expect(JSON.parse(JSON.stringify(reply.payload))).toEqual(reply.payload);
  });

  it("visits only the requested frames", async () => {
    const app = await twoFrameApp();
    const content = await call(app, "analysis.run", {
      id: RDF_ANALYSIS_ID,
      frames: { start: 1 },
    });
    expect((content.result as RunReply).frameIndices).toEqual([1]);
  });

  it("follows only the atoms the selection expression picks", async () => {
    const app = await twoFrameApp();
    const content = await call(app, "analysis.run", {
      id: MSD_ANALYSIS_ID,
      selection: 'element == "Ar"',
    });
    expect(content.error).toBeUndefined();
    const reply = content.result as {
      perFrame: boolean;
      payload: Array<{ mean: number; perParticle: number[] }>;
    };
    expect(reply.perFrame).toBe(false);
    expect(reply.payload).toHaveLength(2);
    expect(reply.payload[1].perParticle).toHaveLength(2);
    // Only the second argon moved, by 1 Å: mean MSD over the two is 0.5.
    expect(reply.payload[1].mean).toBeCloseTo(0.5, 6);
  });

  it("answers a selection the frame cannot evaluate with invalid params", async () => {
    const app = await twoFrameApp();
    const content = await call(app, "analysis.run", {
      id: RDF_ANALYSIS_ID,
      selection: "charge > 0",
    });
    expect(content.error?.code).toBe(-32602);
    expect(String(content.error?.message)).toContain("selection:");
  });

  it("answers an unknown id with invalid params", async () => {
    const app = await twoFrameApp();
    const content = await call(app, "analysis.run", { id: "no.such" });
    expect(content.error?.code).toBe(-32602);
    expect(String(content.error?.message)).toContain("no.such");
  });

  it("refuses an unknown analysis param", async () => {
    const app = await twoFrameApp();
    const content = await call(app, "analysis.run", {
      id: RDF_ANALYSIS_ID,
      params: { bins: 3 },
    });
    expect(content.error?.code).toBe(-32602);
    expect(String(content.error?.message)).toContain("params.bins");
  });

  it("refuses an analysis whose requirements the scene does not meet", async () => {
    const app = await twoFrameApp();
    const content = await call(app, "analysis.run", { id: "transport.vacf" });
    expect(content.error?.code).toBe(-32602);
    expect(String(content.error?.message)).toContain("cannot run");
  });
});
