import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { SliceModifier } from "../../src/modifiers/SliceModifier";
import { ModifierRegistry } from "../../src/pipeline/modifier_registry";
import { ParamError } from "../../src/pipeline/param_schema";
import type { PipelineContext } from "../../src/pipeline/types";
import { chain } from "../scene/scene_fixture";

function builtIns() {
  ModifierRegistry.initialize();
  return ModifierRegistry.getAvailableModifiers().map((entry) => ({
    name: entry.name,
    modifier: entry.factory(),
  }));
}

describe("modifier schemas", () => {
  for (const { name, modifier } of builtIns()) {
    it(`${name} declares what it reads, writes and produces`, () => {
      const { io } = modifier.schema;
      expect(
        io.reads.length + io.writes.length + io.produces.length,
      ).toBeGreaterThan(0);
    });

    it(`${name} reports exactly its declared parameters`, () => {
      const declared = Object.keys(modifier.schema.params).sort();
      expect(Object.keys(modifier.params()).sort()).toEqual(declared);
      // A full record of its own values is always accepted…
      modifier.setParams(modifier.params());
      // …and an unknown one never is.
      expect(() => modifier.setParams({ __unknown__: 1 })).toThrow(ParamError);
    });

    it(`${name} round-trips its parameters through a saved record`, () => {
      const saved = JSON.parse(JSON.stringify(modifier.params()));
      const fresh = builtIns().find((b) => b.name === name)?.modifier;
      expect(fresh?.restoreParams(saved)).toEqual([]);
      expect(fresh?.params()).toEqual(saved);
    });
  }

  it("keeps a restored slicing plane on the first apply", () => {
    const slice = new SliceModifier();
    expect(slice.restoreParams({ offset: 7, slabThickness: 2 })).toEqual([]);
    slice.apply(chain(4), {} as PipelineContext);
    expect(slice.offset).toBe(7);
    expect(slice.slabThickness).toBe(2);
  });

  it("sets a declared parameter and refuses an invalid patch whole", () => {
    const slice = new SliceModifier();
    slice.setParams({ offset: 2, slabThickness: 3 });
    expect(slice.offset).toBe(2);
    expect(slice.slabThickness).toBe(3);
    expect(() => slice.setParams({ offset: 5, slabThickness: -1 })).toThrow(
      /slabThickness: must be > 0/,
    );
    expect(slice.offset).toBe(2);
  });
});
