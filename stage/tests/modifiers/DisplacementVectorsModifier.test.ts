import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import {
  DISPLACEMENT_X,
  DisplacementVectorsModifier,
} from "../../src/modifiers/DisplacementVectorsModifier";
import { createDefaultContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";

describe("DisplacementVectorsModifier", () => {
  test("on its reference frame every displacement is zero", async () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([1]));
    atoms.set("y", new Float64Array([0]));
    atoms.set("z", new Float64Array([0]));
    atoms.set("element", ["C"]);
    frame.set("atoms", atoms);
    const mod = new DisplacementVectorsModifier();
    const out = await mod.apply(
      frame,
      createDefaultContext(frame, {} as MolecularObject, 0),
    );
    expect(
      (out.get("atoms").view(DISPLACEMENT_X) as Float64Array)?.[0],
    ).toBeCloseTo(0, 6);
  });
});
