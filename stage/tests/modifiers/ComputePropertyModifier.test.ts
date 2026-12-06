import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import { ComputePropertyModifier } from "../../src/modifiers/ComputePropertyModifier";
import { createDefaultContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";

describe("ComputePropertyModifier", () => {
  test("writes x + 1 column", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([0, 1, 2]));
    atoms.set("y", new Float64Array([0, 0, 0]));
    atoms.set("z", new Float64Array([0, 0, 0]));
    atoms.set("element", ["H", "C", "H"]);
    frame.set("atoms", atoms);
    const mod = new ComputePropertyModifier();
    mod.setExpression("x + 1");
    mod.setOutputColumn("Compute");
    const out = mod.apply(
      frame,
      createDefaultContext(frame, {} as MolecularObject),
    );
    const col = out.get("atoms").view("Compute") as Float64Array;
    expect(col?.[0]).toBeCloseTo(1, 6);
    expect(col?.[1]).toBeCloseTo(2, 6);
    expect(col?.[2]).toBeCloseTo(3, 6);
  });

  test("a formula the frame cannot answer fails validation, never zeros", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([0, 1]));
    frame.set("atoms", atoms);
    const mod = new ComputePropertyModifier();
    mod.setExpression("charge * 2");
    const result = mod.validate(
      frame,
      createDefaultContext(frame, {} as MolecularObject),
    );
    expect(result.valid).toBe(false);
    expect(result.errors?.join(" ")).toMatch(/no atom column 'charge'/);
  });

  test("needs no element column and counts a condition as 1", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([0, 3]));
    frame.set("atoms", atoms);
    const mod = new ComputePropertyModifier();
    mod.setExpression("x > 1");
    const context = createDefaultContext(frame, {} as MolecularObject);
    expect(mod.validate(frame, context).valid).toBe(true);
    const out = mod.apply(frame, context);
    expect([...(out.get("atoms").view("Compute") as Float64Array)]).toEqual([
      0, 1,
    ]);
  });

  test("refuses a formula that does not parse and a blank output column", () => {
    const mod = new ComputePropertyModifier();
    mod.setParams({ expression: "x * 2", outputColumn: "double_x" });
    expect(mod.params()).toEqual({
      expression: "x * 2",
      outputColumn: "double_x",
    });
    expect(() => mod.setParams({ expression: "x +" })).toThrow(/expression/);
    expect(() => mod.setParams({ outputColumn: " " })).toThrow(/outputColumn/);
    expect(mod.expression).toBe("x * 2");
  });
});
