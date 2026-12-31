import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, rstest, test } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { ComputePropertyModifier } from "../../src/modifiers/ComputePropertyModifier";
import { createDefaultContext } from "../../src/pipeline/types";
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
  return { frame, mod, context: createDefaultContext(frame, {} as MolvisApp) };
}

describe("ComputePropertyModifier", () => {
  test("project formulas allow signed arithmetic but reject updates to shared Math functions", () => {
    const frame = new Frame();
    const ctx = createDefaultContext(frame, {} as MolvisApp);
    const mod = new ComputePropertyModifier();
    // Only validate. Evaluating an accepted update would change Math for other steps.
    const accepts = (expression: string) => {
      mod.fromProjectParams({ expression });
      expect(mod.expression).toBe(expression);
      return mod.validate(frame, ctx).valid;
    };
    expect(accepts("x + +Math.abs(y)")).toBe(true);
    expect(accepts("x - -Math.sqrt(z)")).toBe(true);
    expect(
      ["++Math.abs", "Math.abs++", "--Math.sqrt", "Math.sqrt--"].filter(
        accepts,
      ),
    ).toEqual([]);
  });

  test("keeps imported formulas editable without running arbitrary JavaScript on open", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("element", ["Si"]);
    for (const axis of ["x", "y", "z"]) atoms.set(axis, new Float64Array([3]));
    frame.set("atoms", atoms);
    const ctx = createDefaultContext(frame, {} as MolvisApp);
    const mod = new ComputePropertyModifier();
    mod.fromProjectParams({ expression: "Date.now()", outputColumn: "value" });
    mod.fromProjectParams({ expression: 42, outputColumn: false });
    expect(mod.expression).toBe("Date.now()");
    expect(mod.outputColumn).toBe("value");
    expect(mod.validate(frame, ctx).valid).toBe(false);
    expect(mod.apply(frame, ctx)).toBe(frame);

    mod.fromProjectParams({
      expression: 'element === "Si" ? Math.hypot(atom.x, y, z) / 2 : 0',
    });
    expect(mod.validate(frame, ctx).valid).toBe(true);
    const output = mod.apply(frame, ctx);
    expect((output.get("atoms").view("value") as Float64Array)[0]).toBeCloseTo(
      Math.sqrt(27) / 2,
    );
  });

  test("writes x + 1 column", () => {
    const { frame, mod, context } = example("x + 1");
    frame.get("atoms").set("element", ["H", "C", "H"]);
    mod.setOutputColumn("Compute");
    const out = mod.apply(frame, context);
    expect([...out.get("atoms").view("Compute")]).toEqual([1, 2, 3]);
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

  test("writes booleans as 1 and 0", () => {
    const { frame, mod, context } = example('element === "H"');
    frame.get("atoms").set("element", ["H", "C", "H"]);
    const out = mod.apply(frame, context);
    expect([...out.get("atoms").view("Compute")]).toEqual([1, 0, 1]);
  });

  test("reports the first failed row and preserves an existing column", () => {
    const { frame, mod, context } = example("x ? misspelled : 0");
    frame.get("atoms").set("element", ["H", "C", "H"]);
    frame.get("atoms").set("Compute", new Float64Array([3, 4, 5]));
    expect(() => mod.apply(frame, context)).toThrow(
      /x \? misspelled : 0.*atom 1.*42.*misspelled is not defined/,
    );
    expect([...frame.get("atoms").view("Compute")]).toEqual([3, 4, 5]);
  });

  test("rejects text even if it looks numeric", () => {
    const { frame, mod, context } = example('x === 2 ? "3" : x');
    expect(() => mod.apply(frame, context)).toThrow(/atom 2.*string/);
    expect(frame.get("atoms").has("Compute")).toBe(false);
  });

  test("warns once and writes NaN for both infinity and NaN", () => {
    const { frame, mod, context } = example("x / (x * (x - 1))");
    const warn = rstest.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const out = mod.apply(frame, context);
      expect([...out.get("atoms").view("Compute")]).toEqual([NaN, NaN, 1]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/2 non-finite/));
    } finally {
      warn.mockRestore();
    }
  });

  test.each([
    "x +",
    "  ",
  ])("rejects invalid expression %j before writing", (expr) => {
    const { frame, mod, context } = example(expr);
    expect(mod.validate(frame, context).valid).toBe(false);
    expect(() => mod.apply(frame, context)).toThrow(/expression/i);
    expect(frame.get("atoms").has("Compute")).toBe(false);
  });

  test.each([
    "x",
    "y",
    "z",
    "id",
    "element",
  ])("protects %s in validation and direct use", (name) => {
    const { frame, mod, context } = example("x + 1");
    mod.setOutputColumn(` ${name} `);
    expect(mod.validate(frame, context).valid).toBe(false);
    expect(() => mod.apply(frame, context)).toThrow(name);
  });

  test.each([
    "xu",
    "yu",
    "zu",
  ])("protects %s when it supplies an atom coordinate", (name) => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("xu", Float64Array.of(1, 2));
    atoms.set("yu", Float64Array.of(3, 4));
    atoms.set("zu", Float64Array.of(5, 6));
    frame.set("atoms", atoms);
    const context = createDefaultContext(frame, {} as MolvisApp);
    const mod = new ComputePropertyModifier();
    mod.setExpression("x + y + z");

    mod.setOutputColumn(`${name}_sum`);
    expect(mod.validate(frame, context).valid).toBe(true);
    const out = mod.apply(frame, context);
    expect([...out.get("atoms").view(`${name}_sum`)]).toEqual([9, 12]);

    mod.setOutputColumn(` ${name} `);
    expect(() => mod.apply(frame, context)).toThrow(name);
    expect(mod.validate(frame, context).valid).toBe(false);
  });
});
