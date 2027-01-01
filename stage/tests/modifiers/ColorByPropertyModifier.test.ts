import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import {
  buildCategoricalColorLookup,
  getColorMap,
  listContinuousColorMaps,
} from "../../src/artist/palette";
import {
  COLOR_OVERRIDE_B,
  COLOR_OVERRIDE_G,
  COLOR_OVERRIDE_R,
} from "../../src/color_override_keys";
import { ColorByPropertyModifier } from "../../src/modifiers/ColorByPropertyModifier";
import { IsosurfaceModifier } from "../../src/pipeline/isosurface";
import { createDefaultContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";

function makeFrame(types: string[]): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", new Float64Array(types.length));
  atoms.set("y", new Float64Array(types.length));
  atoms.set("z", new Float64Array(types.length));
  atoms.set("type", types);
  frame.set("atoms", atoms);
  return frame;
}

function extractTypeColors(
  frame: Frame,
): Map<string, [number, number, number]> {
  const atoms = frame.get("atoms");
  const types = (atoms.copy("type") as string[])!;
  const r = (atoms.view(COLOR_OVERRIDE_R) as Float64Array)!;
  const g = (atoms.view(COLOR_OVERRIDE_G) as Float64Array)!;
  const b = (atoms.view(COLOR_OVERRIDE_B) as Float64Array)!;
  const colors = new Map<string, [number, number, number]>();

  for (let i = 0; i < types.length; i++) {
    colors.set(types[i], [r[i], g[i], b[i]]);
  }
  return colors;
}

function colorDistance(
  a: [number, number, number],
  b: [number, number, number],
) {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
}

const mockApp = {} as MolecularObject;

describe("ColorByPropertyModifier", () => {
  it("samples every continuous map in either direction", () => {
    const frame = makeFrame(["low", "inner", "high"]);
    frame.get("atoms").set("charge", Float64Array.of(-2, -1, 2));
    const mod = new ColorByPropertyModifier();
    mod.columnName = "charge";
    const context = createDefaultContext(frame, mockApp);
    expect(mod.colorMap).toBe("viridis");
    expect(mod.reverse).toBe(false);
    for (const name of listContinuousColorMaps()) {
      mod.colorMap = name;
      const cm = getColorMap(name);
      for (const reverse of [false, true]) {
        mod.reverse = reverse;
        const colors = extractTypeColors(mod.apply(frame, context));
        expect(colors.get("low")).toEqual(cm.sample(reverse ? 1 : 0));
        expect(colors.get("inner")).toEqual(cm.sample(reverse ? 0.75 : 0.25));
        expect(colors.get("high")).toEqual(cm.sample(reverse ? 0 : 1));
      }
    }
  });

  it("rejects unknown, categorical and lookup maps without losing the previous choice", () => {
    const mod = new ColorByPropertyModifier();
    mod.colorMap = "grayscale";
    mod.reverse = true;
    for (const name of ["bogus", "ovito", "cpk"]) {
      expect(() => {
        mod.colorMap = name;
      }).toThrow(/colormap/i);
      expect(mod.colorMap).toBe("grayscale");
      expect(mod.reverse).toBe(true);
    }
  });

  it("reverses the manual range and keeps missing values gray", () => {
    const frame = makeFrame(["low", "inner", "missing"]);
    frame.get("atoms").set("charge", Float64Array.of(-2, 1, NaN));
    const mod = new ColorByPropertyModifier();
    mod.columnName = "charge";
    mod.colorMap = "grayscale";
    mod.reverse = true;
    mod.range = { min: 0, max: 4 };
    const context = createDefaultContext(frame, mockApp);
    const colors = extractTypeColors(mod.apply(frame, context));
    expect(colors.get("low")).toEqual([1, 1, 1]);
    expect(colors.get("inner")).toEqual([0.75, 0.75, 0.75]);
    expect(colors.get("missing")).toEqual([0.5, 0.5, 0.5]);
    mod.clampOutOfRange = false;
    expect(extractTypeColors(mod.apply(frame, context)).get("low")).toEqual([
      0.5, 0.5, 0.5,
    ]);
  });

  it("detects and colors unsigned 32-bit values in both modes", () => {
    const frame = makeFrame(["a", "b", "c"]);
    frame.get("atoms").set("flags", Uint32Array.of(0xffffffff, 3, 3));
    const mod = new ColorByPropertyModifier();
    mod.columnName = "flags";
    mod.inspect(frame);
    expect(mod.detectedRange).toEqual({ min: 3, max: 0xffffffff });
    const context = createDefaultContext(frame, mockApp);
    const colors = extractTypeColors(mod.apply(frame, context));
    expect(colors.get("a")).toEqual(getColorMap("viridis").sample(1));
    expect(colors.get("b")).toEqual(getColorMap("viridis").sample(0));

    mod.categorical = true;
    const categories = extractTypeColors(mod.apply(frame, context));
    const lookup = buildCategoricalColorLookup(["3", "4294967295"]);
    expect(categories.get("a")).toEqual(lookup.get("4294967295"));
    expect(categories.get("b")).toEqual(lookup.get("3"));
    expect(categories.get("c")).toEqual(categories.get("b"));
  });

  it("ignores non-finite values in ranges and assigns them neutral gray", () => {
    const frame = makeFrame(["low", "nan", "high", "pos", "neg"]);
    frame
      .get("atoms")
      .set("charge", Float64Array.of(-2, NaN, 2, Infinity, -Infinity));
    const mod = new ColorByPropertyModifier();
    mod.columnName = "charge";
    mod.inspect(frame);
    expect(mod.detectedRange).toEqual({ min: -2, max: 2 });
    const context = createDefaultContext(frame, mockApp);
    const colors = extractTypeColors(mod.apply(frame, context));
    expect(colors.get("low")).toEqual(getColorMap("viridis").sample(0));
    expect(colors.get("high")).toEqual(getColorMap("viridis").sample(1));
    mod.categorical = true;
    const categories = extractTypeColors(mod.apply(frame, context));
    expect(categories.get("low")).toEqual(
      buildCategoricalColorLookup(["-2", "2"]).get("-2"),
    );
    for (const name of ["nan", "pos", "neg"]) {
      expect(colors.get(name)).toEqual([0.5, 0.5, 0.5]);
      expect(categories.get(name)).toEqual([0.5, 0.5, 0.5]);
    }
  });

  it("reports no range and still colors an entirely missing property", () => {
    const frame = makeFrame(["a", "b"]);
    frame.get("atoms").set("charge", Float64Array.of(NaN, -Infinity));
    const mod = new ColorByPropertyModifier();
    mod.columnName = "charge";
    mod.inspect(frame);
    expect(mod.detectedRange).toBeNull();
    const colors = extractTypeColors(
      mod.apply(frame, createDefaultContext(frame, mockApp)),
    );
    expect(colors.get("a")).toEqual([0.5, 0.5, 0.5]);
    expect(colors.get("b")).toEqual([0.5, 0.5, 0.5]);
  });

  it("retains grid, residues, box and metadata without editing the input", () => {
    const frame = makeFrame(["a", "b"]);
    const ids = BigUint64Array.of(9007199254740992n, 9007199254740993n);
    frame.get("atoms").set("id", ids);
    const grid = frame.createBlock("grid");
    const density = Float64Array.of(1, 2, 3, 4, 5, 6, 7, 8);
    grid.set("density", density);
    grid.setShape([2, 2, 2]);
    frame.createBlock("residues").set("name", ["ALA"]);
    frame.box = new Box(
      Cell.lengths(Float64Array.of(5, 6, 7)),
      new Float64Array(3),
      [true, false, true],
    );
    frame.setMeta("step", 123n);
    frame.setMeta("labels", { run: "test" });
    const mod = new ColorByPropertyModifier();
    mod.columnName = "id";
    mod.categorical = true;
    const result = mod.apply(frame, createDefaultContext(frame, mockApp));
    expect(frame.get("atoms").has(COLOR_OVERRIDE_R)).toBe(false);
    expect(
      Array.from(result.get("atoms").copy("id") as BigUint64Array),
    ).toEqual([...ids]);
    const colors = extractTypeColors(result);
    expect(colors.get("a")).not.toEqual(colors.get("b"));
    expect(new IsosurfaceModifier().matches(result)).toBe(true);
    expect(
      Array.from(result.get("grid").copy("density") as Float64Array),
    ).toEqual([...density]);
    expect(Array.from(result.get("residues").copy("name") as string[])).toEqual(
      ["ALA"],
    );
    expect(result.box?.pbc()).toEqual([true, false, true]);
    expect(result.getMeta("step")).toBe(123n);
    expect(result.getMeta("labels")).toEqual({ run: "test" });
  });

  it("uses dataset-level categorical colors for string columns", () => {
    const mod = new ColorByPropertyModifier();
    mod.columnName = "type";

    const frameA = makeFrame(["opls_146", "opls_145", "opls_147"]);
    const frameB = makeFrame(["opls_147", "opls_145", "opls_146"]);

    const resultA = mod.apply(frameA, createDefaultContext(frameA, mockApp));
    const resultB = mod.apply(frameB, createDefaultContext(frameB, mockApp));

    const colorsA = extractTypeColors(resultA);
    const colorsB = extractTypeColors(resultB);

    expect(colorsA.get("opls_145")).toEqual(colorsB.get("opls_145"));
    expect(colorsA.get("opls_146")).toEqual(colorsB.get("opls_146"));
    expect(colorsA.get("opls_147")).toEqual(colorsB.get("opls_147"));
  });

  it("assigns clearly different colors to neighboring opls types", () => {
    const mod = new ColorByPropertyModifier();
    mod.columnName = "type";

    const frame = makeFrame(["opls_145", "opls_146", "opls_147"]);
    const result = mod.apply(frame, createDefaultContext(frame, mockApp));
    const colors = extractTypeColors(result);

    const diff145_146 = colorDistance(
      colors.get("opls_145")!,
      colors.get("opls_146")!,
    );
    const diff146_147 = colorDistance(
      colors.get("opls_146")!,
      colors.get("opls_147")!,
    );

    expect(diff145_146).toBeGreaterThan(0.1);
    expect(diff146_147).toBeGreaterThan(0.1);
  });

  it("keeps a manual range as params and refuses an inverted one", () => {
    const mod = new ColorByPropertyModifier();
    mod.setParams({ columnName: "charge", autoRange: false, rangeMin: -1 });
    expect(mod.range).toEqual({ min: -1, max: 1 });
    mod.range = null;
    // The last manual range is kept while the range is automatic.
    expect(mod.params()).toMatchObject({ autoRange: true, rangeMin: -1 });
    expect(() =>
      mod.setParams({ autoRange: false, rangeMin: 2, rangeMax: 1 }),
    ).toThrow(/rangeMin/);
    expect(mod.range).toBeNull();
  });
});
