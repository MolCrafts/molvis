import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { MolecularSurfaceModifier } from "../../src/modifiers/MolecularSurfaceModifier";
import { RemoteModifier } from "../../src/modifiers/RemoteModifier";
import { SelectModifier } from "../../src/modifiers/SelectModifier";
import { SliceModifier } from "../../src/modifiers/SliceModifier";
import { BondColumnRemapModifier } from "../../src/pipeline/bond_column_remap";
import { BaseModifier } from "../../src/pipeline/modifier";
import { ModifierRegistry } from "../../src/pipeline/modifier_registry";
import {
  type ModifierSchema,
  migrateParams,
  schemaVersion,
} from "../../src/pipeline/param_schema";

ModifierRegistry.initialize();

describe("modifier type ids", () => {
  it("gives every registered entry a type its modifiers report", () => {
    for (const entry of ModifierRegistry.getAvailableModifiers()) {
      expect(entry.type).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(entry.factory().typeId).toBe(entry.type);
    }
  });

  it("keeps one canonical entry per type; legacy names resolve to it", () => {
    const canonical = ModifierRegistry.getAvailableModifiers().filter(
      (e) => !e.legacy,
    );
    expect(new Set(canonical.map((e) => e.type)).size).toBe(canonical.length);
    expect(ModifierRegistry.byType("molecular-surface")?.name).toBe(
      MolecularSurfaceModifier.NAME,
    );
    const legacy = ModifierRegistry.byName("Construct surface mesh");
    expect(legacy?.type).toBe("molecular-surface");
    expect(legacy?.legacy).toBe(true);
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

describe("schema versions and migrations", () => {
  const schema: ModifierSchema = {
    params: {},
    io: { reads: [], writes: [], produces: [] },
    migrations: [
      // v1 → v2: `width` became `thickness`.
      ({ width, ...rest }) => ({ ...rest, thickness: width }),
      // v2 → v3: `thickness` doubled into a full slab.
      (saved) => ({ ...saved, thickness: Number(saved.thickness) * 2 }),
    ],
  };

  it("is one more than the migrations it declares", () => {
    expect(schemaVersion(schema)).toBe(3);
    expect(schemaVersion({ ...schema, migrations: undefined })).toBe(1);
  });

  it("runs the migrations from the saved version up", () => {
    expect(migrateParams(schema, { width: 2 }, 1)).toEqual({
      params: { thickness: 4 },
      problems: [],
    });
    expect(migrateParams(schema, { thickness: 2 }, 2).params).toEqual({
      thickness: 4,
    });
    expect(migrateParams(schema, { thickness: 2 }, 3).params).toEqual({
      thickness: 2,
    });
  });

  it("reports a record from a newer schema instead of guessing", () => {
    const { params, problems } = migrateParams(schema, { thickness: 1 }, 4);
    expect(params).toEqual({ thickness: 1 });
    expect(problems.join()).toMatch(/version 4.*newer than 3/);
  });

  it("refuses a version that is no version", () => {
    for (const version of [0, 1.5, Number.NaN]) {
      expect(() => migrateParams(schema, {}, version)).toThrow(/version/);
    }
  });

  it("is what BaseModifier reports", () => {
    class Versioned extends BaseModifier {
      static readonly TYPE = "versioned";
      readonly schema = schema;
      constructor() {
        super("v", "Versioned", new Set());
      }
      apply = (frame: never) => frame;
    }
    expect(schemaVersion(new Versioned().schema)).toBe(3);
    expect(new Versioned().typeId).toBe("versioned");
  });
});
