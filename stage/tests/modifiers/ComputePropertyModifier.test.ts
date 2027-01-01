import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, rstest, test } from "@rstest/core";
import "../setup_wasm";
import { ComputePropertyModifier } from "../../src/modifiers/ComputePropertyModifier";
import { createDefaultContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";
import { logger } from "../../src/utils/logger";

function example(expression: string) {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", new Float64Array([0, 1, 2]));
  atoms.set("y", new Float64Array([0, 0, 0]));
  atoms.set("z", new Float64Array([0, 0, 0]));
  atoms.set("id", new BigUint64Array([10n, 42n, 99n]));
  frame.set("atoms", atoms);
  const mod = new ComputePropertyModifier();
  mod.setExpression(expression);
  return {
    frame,
    mod,
    context: createDefaultContext(frame, {} as MolecularObject),
  };
}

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

  test("computes without species and preserves the rest of the frame", () => {
    const { frame, mod, context } = example("x + 1");
    const bonds = new Block();
    bonds.set("atomi", new BigUint64Array([10n]));
    bonds.set("atomj", new BigUint64Array([42n]));
    frame.set("bonds", bonds);
    const forces = new Block();
    forces.set("fx", new Float64Array([2, 3, 4]));
    frame.set("forces", forces);
    frame.setMeta("energy", -12);
    frame.setMeta("label", "sample");
    frame.box = new Box(
      Cell.lengths(new Float64Array([5, 5, 5])),
      new Float64Array(3),
      [true, false, true],
    );

    mod.setOutputColumn(" shifted ");
    const out = mod.apply(frame, context);
    expect([...out.get("atoms").view("shifted")]).toEqual([1, 2, 3]);
    expect([...out.get("atoms").view("id")]).toEqual([10n, 42n, 99n]);
    expect([...out.get("bonds").view("atomj")]).toEqual([42n]);
    expect([...out.get("forces").view("fx")]).toEqual([2, 3, 4]);
    expect(out.getMeta("energy")).toBe(-12);
    expect(out.getMeta("label")).toBe("sample");
    expect(out.box?.pbc()).toEqual([true, false, true]);
    expect(frame.get("atoms").has("shifted")).toBe(false);
  });

  test("warns once and keeps non-finite values", () => {
    const { frame, mod, context } = example("1 / (x * (x - 1))");
    const warn = rstest.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const values = mod
        .apply(frame, context)
        .get("atoms")
        .copy("Compute") as Float64Array;
      expect(Number.isFinite(values[0])).toBe(false);
      expect(Number.isFinite(values[1])).toBe(false);
      expect(values[2]).toBe(0.5);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/2 non-finite/));
    } finally {
      warn.mockRestore();
    }
  });

  test.each(["x", "y", "z", "id", "element"])(
    "never writes over %s",
    (name) => {
      const { frame, mod, context } = example("x + 1");
      mod.setOutputColumn(` ${name} `);
      const result = mod.validate(frame, context);
      expect(result.valid).toBe(false);
      expect(result.errors?.[0]).toContain(`"${name}"`);
    },
  );

  test.each(["xu", "yu", "zu"])(
    "never writes over %s when it supplies an atom coordinate",
    (name) => {
      const frame = new Frame();
      const atoms = new Block();
      atoms.set("xu", Float64Array.of(1, 2));
      atoms.set("yu", Float64Array.of(3, 4));
      atoms.set("zu", Float64Array.of(5, 6));
      frame.set("atoms", atoms);
      const context = createDefaultContext(frame, {} as MolecularObject);
      const mod = new ComputePropertyModifier();
      mod.setExpression("xu + yu + zu");

      mod.setOutputColumn(`${name}_sum`);
      expect(mod.validate(frame, context).valid).toBe(true);
      const out = mod.apply(frame, context);
      expect([...out.get("atoms").view(`${name}_sum`)]).toEqual([9, 12]);

      mod.setOutputColumn(name);
      expect(mod.validate(frame, context).valid).toBe(false);
    },
  );
});
