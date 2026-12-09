import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import { InvertSelectionModifier } from "../../src/modifiers/InvertSelectionModifier";
import { ModifierCapability } from "../../src/pipeline/modifier";
import { createDefaultContext, SelectionMask } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";

function threeAtomFrame(): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", new Float64Array([0, 1, 2]));
  atoms.set("y", new Float64Array([0, 0, 0]));
  atoms.set("z", new Float64Array([0, 0, 0]));
  atoms.set("element", ["H", "C", "H"]);
  frame.set("atoms", atoms);
  return frame;
}

describe("InvertSelectionModifier", () => {
  const mockApp = {} as MolecularObject;

  test("declares ConsumesSelection and ProducesSelection", () => {
    const mod = new InvertSelectionModifier();
    expect(mod.capabilities.has(ModifierCapability.ConsumesSelection)).toBe(
      true,
    );
    expect(mod.capabilities.has(ModifierCapability.ProducesSelection)).toBe(
      true,
    );
  });

  test("fromIndices([0,2]) inverts to only index 1", () => {
    const frame = threeAtomFrame();
    const context = createDefaultContext(frame, mockApp);
    context.currentSelection = SelectionMask.fromIndices(3, [0, 2]);

    new InvertSelectionModifier("inv").apply(frame, context);

    expect(context.currentSelection.count()).toBe(1);
    expect(context.currentSelection.isSelected(0)).toBe(false);
    expect(context.currentSelection.isSelected(1)).toBe(true);
    expect(context.currentSelection.isSelected(2)).toBe(false);
    expect(context.outputs.selections.get("inv")?.isSelected(1)).toBe(true);
  });

  test("all inverts to none", () => {
    const frame = threeAtomFrame();
    const context = createDefaultContext(frame, mockApp);
    context.currentSelection = SelectionMask.all(3);
    new InvertSelectionModifier().apply(frame, context);
    expect(context.currentSelection.isEmpty()).toBe(true);
  });

  test("none inverts to all", () => {
    const frame = threeAtomFrame();
    const context = createDefaultContext(frame, mockApp);
    context.currentSelection = SelectionMask.none(3);
    new InvertSelectionModifier().apply(frame, context);
    expect(context.currentSelection.isAll()).toBe(true);
  });
});
