import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { MolecularSurfaceModifier } from "../../src/modifiers/MolecularSurfaceModifier";
import { RemoteModifier } from "../../src/modifiers/RemoteModifier";
import { SelectModifier } from "../../src/modifiers/SelectModifier";
import { SliceModifier } from "../../src/modifiers/SliceModifier";
import { BondColumnRemapModifier } from "../../src/pipeline/bond_column_remap";
import { ModifierRegistry } from "../../src/pipeline/modifier_registry";

ModifierRegistry.initialize();

describe("modifier type ids", () => {
  it("gives every registered entry a type its modifiers report", () => {
    for (const entry of ModifierRegistry.types()) {
      expect(entry.type).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(entry.factory().typeId).toBe(entry.type);
    }
  });

  it("keeps one entry per type", () => {
    const types = ModifierRegistry.types();
    expect(new Set(types.map((e) => e.type)).size).toBe(types.length);
    expect(ModifierRegistry.byType("molecular-surface")?.name).toBe(
      MolecularSurfaceModifier.NAME,
    );
  });

  it("registers the steps a scene can hold but the menu does not offer", () => {
    // A manual selection and the loader's bond remap are saved with the
    // scene; without an entry they were dropped on load.
    expect(ModifierRegistry.byType(SelectModifier.TYPE)?.userAddable).toBe(
      false,
    );
    expect(
      ModifierRegistry.byType(BondColumnRemapModifier.TYPE)?.userAddable,
    ).toBe(false);
  });

  it("reads the type from the class itself, never an ancestor's", () => {
    expect(new SliceModifier().typeId).toBe("slice");
    expect(
      new RemoteModifier({ remoteId: "f", name: "f", call: () => null }).typeId,
    ).toBe("remote");
    class Untyped extends SliceModifier {}
    expect(() => new Untyped().typeId).toThrow(/Untyped declares no TYPE/);
  });

  it("refuses a second type under a name already taken", () => {
    expect(() =>
      ModifierRegistry.register({
        type: "not-slice",
        name: "Slice",
        category: "Modification",
        factory: () => new SliceModifier(),
      }),
    ).toThrow(/Slice.*slice/);
  });

  it("finds a renamed entry by its type", () => {
    const entry = ModifierRegistry.byType("slice");
    if (!entry) throw new Error("slice is registered");
    ModifierRegistry.register({ ...entry, name: "Slab" });
    try {
      expect(ModifierRegistry.byType("slice")?.name).toBe("Slab");
      expect(ModifierRegistry.byName("Slice")).toBeUndefined();
    } finally {
      ModifierRegistry.register(entry);
    }
  });
});
