import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import { ComputePropertyModifier } from "../../src/modifiers/ComputePropertyModifier";
import { ExpressionSelectionModifier } from "../../src/modifiers/ExpressionSelectionModifier";
import { createDefaultContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";
import { NamedSelections } from "../../src/scene/named_selections";

describe("ExpressionSelectionModifier", () => {
  // Mock app
  const mockApp = {
    selections: new NamedSelections(),
  } as unknown as MolecularObject;

  test("Should support selection by element", () => {
    // Setup Frame
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([0, 1, 2]));
    atoms.set("y", new Float64Array([0, 0, 0]));
    atoms.set("z", new Float64Array([0, 0, 0]));
    atoms.set("element", ["H", "C", "H"]);
    frame.set("atoms", atoms);

    // Context
    const context = createDefaultContext(frame, mockApp);

    // Modifier
    const modifier = new ExpressionSelectionModifier("test-1", "element C");

    // Validate
    expect(modifier.validate(frame, context).valid).toBe(true);

    // Apply
    modifier.apply(frame, context);

    // Check selection
    const selection = context.currentSelection;
    expect(selection.count()).toBe(1);
    expect(selection.isSelected(1)).toBe(true);
    expect(selection.isSelected(0)).toBe(false);
  });

  test("Should support coordinate expressions", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([0, 10, -5]));
    atoms.set("y", new Float64Array([0, 0, 0]));
    atoms.set("z", new Float64Array([0, 0, 0]));
    atoms.set("element", ["H", "H", "H"]);
    frame.set("atoms", atoms);

    const context = createDefaultContext(frame, mockApp);
    const modifier = new ExpressionSelectionModifier("test-2", "x > 5");

    modifier.apply(frame, context);

    expect(context.currentSelection.isSelected(1)).toBe(true); // 10 > 5
    expect(context.currentSelection.isSelected(0)).toBe(false);
    expect(context.currentSelection.isSelected(2)).toBe(false);
  });

  test("Should handle invalid expressions gracefully during apply", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([0]));
    atoms.set("y", new Float64Array([0]));
    atoms.set("z", new Float64Array([0]));
    atoms.set("element", ["H"]);
    frame.set("atoms", atoms);

    const context = createDefaultContext(frame, mockApp);

    // Empty expression should be VALID now
    const modifierEmpty = new ExpressionSelectionModifier("test-empty", "");
    expect(modifierEmpty.validate(frame, context).valid).toBe(true);
    // Apply should work (no selection)
    modifierEmpty.apply(frame, context);
    expect(context.currentSelection.count()).toBe(0);

    // Syntax error still invalid
    const modifierInvalid = new ExpressionSelectionModifier(
      "test-err",
      "element ==",
    );

    const validation = modifierInvalid.validate(frame, context);
    expect(validation.valid).toBe(false);
  });

  test("rejects an expression that fails on the input frame", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([0, 1]));
    atoms.set("y", new Float64Array(2));
    atoms.set("z", new Float64Array(2));
    atoms.set("element", ["H", "C"]);
    frame.set("atoms", atoms);
    const modifier = new ExpressionSelectionModifier("bad", "charge > 0");

    const result = modifier.validate(
      frame,
      createDefaultContext(frame, mockApp),
    );

    expect(result.valid).toBe(false);
    expect(result.errors?.join(" ")).toMatch(/no atom column 'charge'/);
  });

  test("reads an earlier named selection as $name", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([0, 1, 2]));
    atoms.set("y", new Float64Array(3));
    atoms.set("z", new Float64Array(3));
    atoms.set("element", ["H", "C", "C"]);
    frame.set("atoms", atoms);
    const context = createDefaultContext(frame, mockApp);
    const first = new ExpressionSelectionModifier("Alpha", "x < 1.5");
    const second = new ExpressionSelectionModifier(
      "Bravo",
      "$Alpha and element C",
    );

    for (const modifier of [first, second]) {
      expect(modifier.validate(frame, context).valid).toBe(true);
      modifier.apply(frame, context);
    }

    expect(context.currentSelection.getIndices()).toEqual([1]);
  });

  test("selects from a column an earlier step computed", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", Float64Array.of(1, 3));
    atoms.set("y", new Float64Array(2));
    atoms.set("z", new Float64Array(2));
    frame.set("atoms", atoms);
    const context = createDefaultContext(frame, mockApp);
    const compute = new ComputePropertyModifier();
    compute.setExpression("x * x");
    compute.setOutputColumn("squared");
    const output = compute.apply(frame, context);
    const select = new ExpressionSelectionModifier("sq", "squared > 4");

    expect(select.validate(output, context).valid).toBe(true);
    select.apply(output, context);
    expect(context.currentSelection.getIndices()).toEqual([1]);
    expect(select.validate(frame, context).valid).toBe(false);
  });
});
