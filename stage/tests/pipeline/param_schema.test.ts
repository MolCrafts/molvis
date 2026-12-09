import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import {
  defaultParams,
  ParamError,
  type ParamFields,
  sanitizeParams,
  validateParams,
} from "../../src/pipeline/param_schema";

const FIELDS: ParamFields = {
  cutoff: {
    kind: "number",
    label: "Cutoff",
    default: 1.5,
    min: 0,
    minExclusive: true,
  },
  count: {
    kind: "number",
    label: "Count",
    default: 1,
    integer: true,
    min: 1,
    max: 8,
  },
  mode: { kind: "enum", label: "Mode", options: ["a", "b"], default: "a" },
  on: { kind: "boolean", label: "On", default: false },
  color: { kind: "color", label: "Color", default: null, nullable: true },
  where: { kind: "expression", label: "Where", default: "" },
  normal: { kind: "vector3", label: "Normal", default: [1, 0, 0] },
  pairs: {
    kind: "list",
    label: "Pairs",
    default: [],
    item: {
      kind: "record",
      label: "Pair",
      fields: {
        a: { kind: "string", label: "A", default: "" },
        max: { kind: "number", label: "Max", default: 2, min: 0 },
      },
    },
  },
  solvent: {
    kind: "record",
    label: "Solvent",
    fields: {
      probe: { kind: "number", label: "Probe", default: 1.4, min: 0 },
      domain: {
        kind: "enum",
        label: "Domain",
        options: ["atoms", "cell"],
        default: "atoms",
      },
    },
  },
};

describe("param schema", () => {
  it("gives every field its default, fresh each time", () => {
    const a = defaultParams(FIELDS);
    expect(a).toEqual({
      cutoff: 1.5,
      count: 1,
      mode: "a",
      on: false,
      color: null,
      where: "",
      normal: [1, 0, 0],
      pairs: [],
      solvent: { probe: 1.4, domain: "atoms" },
    });
    (a.normal as number[])[0] = 9;
    expect(defaultParams(FIELDS).normal).toEqual([1, 0, 0]);
  });

  it("applies a valid patch, merging a nested record", () => {
    const next = validateParams(
      FIELDS,
      { cutoff: 2, solvent: { domain: "cell" }, pairs: [{ a: "Zr", max: 3 }] },
      defaultParams(FIELDS),
    );
    expect(next.cutoff).toBe(2);
    expect(next.solvent).toEqual({ probe: 1.4, domain: "cell" });
    expect(next.pairs).toEqual([{ a: "Zr", max: 3 }]);
  });

  it("names every problem and applies nothing", () => {
    const current = defaultParams(FIELDS);
    let error: unknown;
    try {
      validateParams(
        FIELDS,
        {
          cutoff: 0,
          count: 2.5,
          mode: "c",
          color: "red",
          where: "x <",
          normal: [1, 2],
          pairs: [{ a: "Zr", max: -1 }],
          bogus: 1,
        },
        current,
      );
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ParamError);
    const problems = (error as ParamError).problems.join("\n");
    for (const path of [
      "cutoff: must be > 0",
      "count: must be an integer",
      "mode: must be one of a, b",
      "color: must be #RRGGBB or null",
      "where:",
      "normal: must be three finite numbers",
      "pairs[0].max: must be >= 0",
      "bogus: unknown parameter",
    ]) {
      expect(problems).toContain(path);
    }
    expect(current).toEqual(defaultParams(FIELDS));
  });

  it("restores a saved record leniently, dropping only the broken fields", () => {
    const { values, dropped } = sanitizeParams(
      FIELDS,
      { cutoff: 3, mode: "zzz", legacy: true },
      defaultParams(FIELDS),
    );
    expect(values.cutoff).toBe(3);
    expect(values.mode).toBe("a");
    expect(dropped).toHaveLength(2);
  });
});
