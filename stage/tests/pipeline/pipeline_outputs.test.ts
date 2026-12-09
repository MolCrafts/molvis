import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { CenterOfMassModifier } from "../../src/modifiers/CenterOfMassModifier";
import { RadiusOfGyrationModifier } from "../../src/modifiers/RadiusOfGyrationModifier";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import { PipelineOutputs } from "../../src/pipeline/outputs";
import { createDefaultContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";
import { MolecularScene } from "../../src/scene/molecular_scene";
import { services } from "../scene/scene_fixture";

/** Two clusters of two atoms: x 0/2 and x 20/22. */
function twoClusters(): Frame {
  const atoms = new Block();
  atoms.set("x", new Float64Array([0, 2, 20, 22]));
  atoms.set("y", new Float64Array(4));
  atoms.set("z", new Float64Array(4));
  atoms.set("element", ["C", "C", "C", "C"]);
  atoms.set("cluster_1", new Int32Array([0, 0, 1, 1]));
  const frame = new Frame();
  frame.set("atoms", atoms);
  return frame;
}

describe("pipeline outputs", () => {
  it("collects every non-frame result in one typed container", () => {
    const context = createDefaultContext(
      new Frame(),
      {} as unknown as MolecularObject,
    );
    expect(context.outputs).toBeInstanceOf(PipelineOutputs);
    for (const adHoc of [
      "selectionSet",
      "selectionCache",
      "selectedBondIds",
      "suppressHighlight",
      "surfaces",
      "polyhedra",
    ]) {
      expect(adHoc in context).toBe(false);
    }
  });

  it("publishes cluster centres and radii of gyration as tables", async () => {
    const scene = new MolecularScene(services());
    const m = await scene.load("m", new MemoryDataSource(twoClusters()));
    const com = new CenterOfMassModifier("com");
    const rg = new RadiusOfGyrationModifier("rg");
    m.pipeline.addModifier(com);
    m.pipeline.addModifier(rg);
    const { context } = await m.render();

    const centres = context.outputs.tables.get(com.id);
    expect(centres?.columns.map((c) => c.name)).toEqual([
      "cluster",
      "x",
      "y",
      "z",
      "mass",
    ]);
    expect(Array.from(centres?.columns[1].values ?? [])).toEqual([1, 21]);
    expect(context.outputs.attributes.get(`${com.id}.clusters`)).toBe(2);

    const radii = context.outputs.tables.get(rg.id);
    expect(radii?.columns.map((c) => c.name)).toEqual([
      "cluster",
      "rg",
      "x",
      "y",
      "z",
    ]);
    expect(Array.from(radii?.columns[1].values ?? [])).toEqual([1, 1]);
    expect(context.outputs.attributes.get(`${rg.id}.clusters`)).toBe(2);
  });
});
