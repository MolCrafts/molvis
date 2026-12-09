import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import { SelectOverlappingModifier } from "../../src/modifiers/SelectOverlappingModifier";
import { createDefaultContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";

describe("SelectOverlappingModifier", () => {
  test("selects close pair, not distant atom", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([0, 0.2, 5]));
    atoms.set("y", new Float64Array([0, 0, 0]));
    atoms.set("z", new Float64Array([0, 0, 0]));
    atoms.set("element", ["C", "C", "C"]);
    frame.set("atoms", atoms);
    frame.box = new Box(
      Cell.lengths(new Float64Array([20, 20, 20])),
      new Float64Array(3),
      [true, true, true],
    );
    const ctx = createDefaultContext(frame, {} as MolecularObject);
    const mod = new SelectOverlappingModifier();
    mod.setCutoff(0.5);
    mod.apply(frame, ctx);
    expect(ctx.currentSelection.isSelected(0)).toBe(true);
    expect(ctx.currentSelection.isSelected(1)).toBe(true);
    expect(ctx.currentSelection.isSelected(2)).toBe(false);
  });
});
