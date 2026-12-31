import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { ExpressionSelectionModifier } from "../../src/modifiers/ExpressionSelectionModifier";
import { createDefaultContext } from "../../src/pipeline/types";

describe("ExpressionSelectionModifier", () => {
  // Mock app
  const mockApp = {} as MolvisApp;

  test("a vector and a large identifier use the same row as the coordinates", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", Float64Array.of(1, 2));
    atoms.set("y", Float64Array.of(3, 4));
    atoms.set("z", Float64Array.of(5, 6));
    atoms.set("element", ["H", "C"]);
    atoms.set("id", BigUint64Array.of(9007199254740992n, 9007199254740993n));
    atoms.set("force.xyz", Float64Array.of(1, 0, 0, 0, 2, 0), [2, 3]);
    frame.set("atoms", atoms);
    const context = createDefaultContext(frame, mockApp);
    const modifier = new ExpressionSelectionModifier(
      "force",
      "atom['force.xyz'][1] === x && y + z === 10 && element === 'C' && atom.id === 9007199254740993n",
    );
    modifier.apply(frame, context);
    expect(context.currentSelection.getIndices()).toEqual([1]);
  });

  test("reads integer columns and file IDs independently of row IDs without species", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("id", BigUint64Array.of(18n, 42n));
    atoms.set("group", Int32Array.of(1, -1));
    frame.set("atoms", atoms);
    const context = createDefaultContext(frame, mockApp);
    const modifier = new ExpressionSelectionModifier(
      "group",
      "atom.id === 42 && atom.group < 0 && id === 1 && index === id",
    );
    modifier.apply(frame, context);
    expect(context.currentSelection.getIndices()).toEqual([1]);
    modifier.expression = "atom.group > 1";
    modifier.apply(frame, context);
    expect(context.currentSelection.isEmpty()).toBe(true);
    modifier.expression = "atom.unknown === 0";
    expect(() => modifier.apply(frame, context)).toThrow(/unknown/);
    modifier.expression = "elment == 'C'";
    expect(() => modifier.apply(frame, context)).toThrow(/elment/);
  });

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
    const modifier = new ExpressionSelectionModifier(
      "test-1",
      "element == 'C'",
    );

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

    // Validate should catch it or apply should handle it?
    // In code, validate tries `new Function`.
    const validation = modifierInvalid.validate(frame, context);
    expect(validation.valid).toBe(false);
  });
});
