import type { Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { frameWithCoords } from "../../src/coords/frame_coords";
import {
  DISPLACEMENT_X,
  DisplacementVectorsModifier,
} from "../../src/modifiers/DisplacementVectorsModifier";
import { ExpressionSelectionModifier } from "../../src/modifiers/ExpressionSelectionModifier";
import { FreezePropertyModifier } from "../../src/modifiers/FreezePropertyModifier";
import { SmoothTrajectoryModifier } from "../../src/modifiers/SmoothTrajectoryModifier";
import { FileDataSource } from "../../src/pipeline/data_source";
import { BaseModifier, ModifierCapability } from "../../src/pipeline/modifier";
import type { ModifierSchema } from "../../src/pipeline/param_schema";
import {
  evaluateSeries,
  PipelineTrajectory,
} from "../../src/pipeline/pipeline_trajectory";
import type { PipelineContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";
import { MolecularScene } from "../../src/scene/molecular_scene";
import { Trajectory } from "../../src/system/trajectory";
import { chain, services } from "../scene/scene_fixture";

/** Moves every atom 100 Å along x per frame index: an upstream only the pipeline knows. */
class Shift extends BaseModifier {
  readonly schema: ModifierSchema = {
    params: {},
    io: { reads: ["atoms.x"], writes: ["atoms.x"], produces: [] },
  };

  constructor() {
    super("shift", "Shift", new Set([ModifierCapability.TransformsData]));
  }

  apply(input: Frame, context: PipelineContext): Frame {
    const atoms = input.get("atoms");
    const x = (atoms.view("x") as Float64Array).map(
      (v) => v + 100 * (context.frameIndex ?? 0),
    );
    return frameWithCoords(
      input,
      x,
      atoms.copy("y") as Float64Array,
      atoms.copy("z") as Float64Array,
    );
  }
}

/** Two frames of a 4-atom chain, the second 10 Å further along x, behind {@link Shift}. */
async function shifted(): Promise<MolecularObject> {
  const scene = new MolecularScene(services());
  const moved = chain(4);
  const atoms = moved.get("atoms");
  atoms.set(
    "x",
    (atoms.view("x") as Float64Array).map((x) => x + 10),
  );
  const m = await scene.load(
    "m",
    new FileDataSource(new Trajectory([chain(4), moved])),
  );
  m.pipeline.addModifier(new Shift());
  return m;
}

function x0(frame: Frame, column = "x"): number {
  return (frame.get("atoms").view(column) as Float64Array)[0];
}

describe("cross-frame steps read the upstream pipeline", () => {
  it("displacements are measured from the reference frame's upstream output", async () => {
    const m = await shifted();
    m.pipeline.addModifier(new DisplacementVectorsModifier("disp"));
    m.system.trajectory.seek(1);
    const { frame } = await m.render();
    // Raw trajectory would give 10; the upstream adds 100 at frame 1.
    expect(x0(frame, DISPLACEMENT_X)).toBeCloseTo(110, 6);
  });

  it("smoothing averages upstream frames", async () => {
    const m = await shifted();
    const smooth = new SmoothTrajectoryModifier("smooth");
    smooth.setWindowHalf(1);
    m.pipeline.addModifier(smooth);
    const { frame } = await m.render();
    expect(x0(frame)).toBeCloseTo((0 + 110) / 2, 6);
  });

  it("freezing snapshots the upstream first frame, whichever frame shows first", async () => {
    const m = await shifted();
    const freeze = new FreezePropertyModifier("freeze");
    freeze.setColumn("x");
    m.pipeline.addModifier(freeze);
    m.system.trajectory.seek(1);
    const { frame } = await m.render();
    expect(x0(frame)).toBeCloseTo(0, 6);
  });
});

describe("pipeline outputs over frames", () => {
  it("a selection publishes its count", async () => {
    const m = await shifted();
    const far = new ExpressionSelectionModifier("far", "x > 50");
    m.pipeline.addModifier(far);
    const { outputs } = await m.pipeline.evaluate(1, m);
    expect(outputs.attributes.get(`${far.id}.count`)).toBe(4);
  });

  it("analysis reads evaluated frames", async () => {
    const m = await shifted();
    const frames = new PipelineTrajectory(m);
    expect(frames.length).toBe(2);
    expect(x0(await frames.frame(1))).toBeCloseTo(110, 6);
  });

  it("a series evaluates an attribute at each frame", async () => {
    const m = await shifted();
    const far = new ExpressionSelectionModifier("far", "x > 50");
    m.pipeline.addModifier(far);
    expect(await evaluateSeries(m, `${far.id}.count`, [0, 1])).toEqual([0, 4]);
  });
});
