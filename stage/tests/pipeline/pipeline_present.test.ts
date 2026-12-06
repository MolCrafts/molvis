import type { Frame } from "@molcrafts/molvis-core/molrs";
import { afterEach, describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { setComputeRuntimeForTests } from "../../src/compute/runtime";
import { MolecularSurfaceModifier } from "../../src/modifiers/MolecularSurfaceModifier";
import { FileDataSource } from "../../src/pipeline/data_source";
import { BaseModifier, ModifierCapability } from "../../src/pipeline/modifier";
import type { ModifierSchema } from "../../src/pipeline/param_schema";
import { PipelineCancelledError } from "../../src/pipeline/run_steps";
import type { PipelineContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";
import { MolecularScene } from "../../src/scene/molecular_scene";
import { Trajectory } from "../../src/system/trajectory";
import { chain, services } from "../scene/scene_fixture";
import { installInProcessSurfaceHost } from "../workload_test_helpers";

/** Publishes the frame's first x as an attribute; waits on `gate` if set. */
class Probe extends BaseModifier {
  runs = 0;
  gate: Promise<void> | null = null;
  readonly schema: ModifierSchema = {
    params: {},
    io: { reads: ["atoms.x"], writes: [], produces: ["global"] },
  };

  constructor(id: string) {
    super(id, `Probe ${id}`, new Set([ModifierCapability.TransformsData]));
  }

  async apply(input: Frame, context: PipelineContext): Promise<Frame> {
    this.runs += 1;
    if (this.gate) await this.gate;
    const x = input.get("atoms").view("x") as Float64Array;
    context.outputs.attributes.set(`${this.id}.x0`, x[0]);
    return input;
  }
}

/** Counts its paints. */
class Painter extends BaseModifier {
  paints = 0;
  readonly schema: ModifierSchema = {
    params: {},
    io: { reads: [], writes: [], produces: ["drawing"] },
  };

  constructor(id: string) {
    super(id, `Painter ${id}`, new Set([ModifierCapability.Draws]));
  }

  apply(input: Frame): Frame {
    this.paints += 1;
    return input;
  }
}

/** Two frames: the second shifted by 10 Å in x. */
async function twoFrames(): Promise<MolecularObject> {
  const scene = new MolecularScene(services());
  const shifted = chain(4);
  const atoms = shifted.get("atoms");
  atoms.set(
    "x",
    (atoms.view("x") as Float64Array).map((x) => x + 10),
  );
  return scene.load(
    "m",
    new FileDataSource(new Trajectory([chain(4), shifted])),
  );
}

afterEach(() => setComputeRuntimeForTests(null));

describe("compute and present", () => {
  it("drops a superseded run before it presents", async () => {
    const m = await twoFrames();
    const probe = new Probe("probe");
    const painter = new Painter("paint");
    m.pipeline.addModifier(probe);
    m.pipeline.addModifier(painter);
    await m.render();
    const painted = painter.paints;

    let open = () => {};
    probe.gate = new Promise((resolve) => {
      open = resolve;
    });
    const stale = m.render();
    probe.gate = null;
    m.system.trajectory.seek(1);
    const fresh = await m.render();
    open();

    await expect(stale).rejects.toBeInstanceOf(PipelineCancelledError);
    expect(fresh.context.outputs.attributes.get(`${probe.id}.x0`)).toBe(10);
    expect(painter.paints).toBe(painted + 1);
  });

  it("evaluates another frame without painting it", async () => {
    const m = await twoFrames();
    const probe = new Probe("probe");
    const painter = new Painter("paint");
    m.pipeline.addModifier(probe);
    m.pipeline.addModifier(painter);
    await m.render();
    const [runs, paints] = [probe.runs, painter.paints];

    const result = await m.pipeline.evaluate(1, m);
    expect(result.outputs.attributes.get(`${probe.id}.x0`)).toBe(10);
    expect(painter.paints).toBe(paints);

    // The presented frame keeps its cached run.
    await m.render();
    expect(probe.runs).toBe(runs + 1);
  });

  it("builds a molecular surface on the compute worker, and cancels it", async () => {
    const host = installInProcessSurfaceHost({ hold: true });
    const m = await twoFrames();
    const surface = new MolecularSurfaceModifier("surface");
    surface.setAlgorithm("hull");
    m.pipeline.addModifier(surface, { attachDraw: false });

    const pending = m.render();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(host.posted).toHaveLength(1);
    m.pipeline.cancel();
    await expect(pending).rejects.toBeInstanceOf(PipelineCancelledError);
    expect(host.worker.cancelledIds).toEqual(host.posted);

    const done = m.render();
    await new Promise((resolve) => setTimeout(resolve, 0));
    host.release();
    const { context } = await done;
    const [part] = context.outputs.surfaces.get(surface.id) ?? [];
    expect(part?.mesh.indices.length ?? 0).toBeGreaterThan(0);
  });
});
