import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { ComputePropertyModifier } from "../../src/modifiers/ComputePropertyModifier";
import { ExpressionSelectionModifier } from "../../src/modifiers/ExpressionSelectionModifier";
import { createDefaultContext } from "../../src/pipeline/types";

describe("ExpressionSelectionModifier", () => {
  // Mock app
  const mockApp = {} as MolvisApp;

  test.each([
    "['C', 'O'].includes(element)",
    "[1, 3].includes(index)",
    "2. / (x + 1) === 1",
    "x\n / 2 === .5",
    "Math.abs(atom.x) / 2 === .5 && y < Math.PI",
    "(Math.abs)(x) === 1",
    "((Math.abs))(x - 1) < .5",
    "(x < 0 ? Math.ceil : Math.floor)(x) === 1",
    "(x ?? 0) === 1",
    "((x ?? 0) < 0 ? Math.ceil : Math.floor)(x) === 1",
  ])("project parameters preserve the selected atoms for %s", (expression) => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([0, 1, 2]));
    atoms.set("y", new Float64Array(3));
    atoms.set("z", new Float64Array(3));
    atoms.set("element", ["H", "C", "H"]);
    frame.set("atoms", atoms);

    const original = new ExpressionSelectionModifier("old", expression, "site");
    const restored = new ExpressionSelectionModifier("new", "");
    restored.fromProjectParams(
      JSON.parse(JSON.stringify(original.toProjectParams())),
    );
    for (const modifier of [original, restored]) {
      const context = createDefaultContext(frame, mockApp);
      modifier.apply(frame, context);
      expect(context.currentSelection.getIndices()).toEqual([1]);
      expect(modifier.expression).toBe(expression);
      expect(modifier.selectionName).toBe("site");
    }
  });

  test.each([
    "x(2) > 0",
    "element('C')",
    "Math.PI() > 0",
    "Math.abs(x)()",
    "(x)(2)",
    "(Math.PI)(x)",
    "(Math.abs(x))(2)",
    "(x < 0 ? x : Math.abs)(x)",
    "(x < 0 ? Math.abs : x)(x)",
    "(x ?? Math.abs)(x)",
    "(Math.abs(x) ?? Math.floor)(x)",
    "((x ?? 0) ?? Math.abs)(x)",
    "['C', 'O'].includes(element)()",
    "Math.unknown(x)",
    "x / /2",
    "atom.constructor()",
  ])("invalid project predicate %s keeps the default expression", (expression) => {
    const restored = new ExpressionSelectionModifier("new", "");
    restored.fromProjectParams({ expression, selectionName: "site" });
    expect(restored.expression).toBe("");
    expect(restored.selectionName).toBe("site");
  });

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

  test("selects from a computed column and validates against the current input", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", Float64Array.of(1, 3));
    atoms.set("y", Float64Array.of(0, 0));
    atoms.set("z", Float64Array.of(0, 0));
    atoms.set("element", ["H", "C"]);
    frame.set("atoms", atoms);
    const context = createDefaultContext(frame, mockApp);
    const compute = new ComputePropertyModifier();
    compute.setExpression("x * x");
    compute.setOutputColumn("squared");
    const output = compute.apply(frame, context);
    const select = new ExpressionSelectionModifier(
      "sq",
      "squared > 4",
      "outer",
    );

    expect(select.validate(output, context).valid).toBe(true);
    expect(select.apply(output, context)).toBe(output);
    expect(context.selectionSet.get("outer")?.isSelected(1)).toBe(true);
    expect(context.currentSelection.count()).toBe(1);
    const invalid = select.validate(frame, context);
    expect(invalid.valid).toBe(false);
    expect(invalid.errors?.[0]).toMatch(/squared.*element/);
    expect(() => select.apply(frame, context)).toThrow(/squared.*element/);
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
