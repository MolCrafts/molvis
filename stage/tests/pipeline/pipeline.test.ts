import type { Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import { executionOrder } from "../../src/pipeline/execution_order";
import type { Modifier } from "../../src/pipeline/modifier";
import { ModifierCapability } from "../../src/pipeline/modifier";
import { ModifierPipeline } from "../../src/pipeline/pipeline";

function makeTestModifier(
  id: string,
  name = "Test Modifier",
  capabilities: ReadonlySet<ModifierCapability> = new Set([
    ModifierCapability.TransformsData,
  ]),
): Modifier {
  return {
    id,
    name,
    typeId: "test",
    enabled: true,
    selectionScopeId: null,
    sourceOwnerId: null,
    highlightColor: null,
    capabilities,
    matches: () => false,
    isApplicable: () => true,
    apply: (frame: Frame) => frame,
    validate: () => ({ valid: true }),
    applyVisibility: () => {},
    schema: { params: {}, io: { reads: [], writes: [], produces: [] } },
    params: () => ({}),
    setParams: () => {},
    restoreParams: () => [],
  };
}

/**
 * Test suite for Pipeline System
 */
describe("Pipeline System", () => {
  describe("Modifier", () => {
    it("should create a modifier implementation", () => {
      const testModifier = makeTestModifier("test-1");

      expect(testModifier.id).toBe("test-1");
      expect(testModifier.name).toBe("Test Modifier");
      expect(testModifier.enabled).toBe(true);
    });

    it("should be able to enable/disable modifier", () => {
      const testModifier = makeTestModifier("test-2");

      expect(testModifier.enabled).toBe(true);

      testModifier.enabled = false;
      expect(testModifier.enabled).toBe(false);

      testModifier.enabled = true;
      expect(testModifier.enabled).toBe(true);
    });
  });

  describe("ModifierPipeline", () => {
    it("should add modifiers to pipeline", () => {
      const pipeline = new ModifierPipeline();

      const testModifier = makeTestModifier("test-1");

      pipeline.addModifier(testModifier);

      const modifiers = pipeline.getEntries();
      expect(modifiers.length).toBe(1);
      // ID is reassigned by addModifier to a NATO name
      expect(testModifier.id).toBe(modifiers[0].id);
    });

    it("should remove modifiers from pipeline", () => {
      const pipeline = new ModifierPipeline();

      const testModifier = makeTestModifier("test-1");

      pipeline.addModifier(testModifier);
      expect(pipeline.getEntries().length).toBe(1);

      pipeline.removeEntry(testModifier.id); // use reassigned ID
      expect(pipeline.getEntries().length).toBe(0);
    });

    it("should clear all modifiers", () => {
      const pipeline = new ModifierPipeline();

      const modifier1 = makeTestModifier("test-1", "Test 1");
      const modifier2 = makeTestModifier("test-2", "Test 2");

      pipeline.addModifier(modifier1);
      pipeline.addModifier(modifier2);
      expect(pipeline.getEntries().length).toBe(2);

      pipeline.clear();
      expect(pipeline.getEntries().length).toBe(0);
    });

    it("auto-inserts pure TransformsData before the first Draws modifier", () => {
      const pipeline = new ModifierPipeline();
      const draw = makeTestModifier(
        "draw",
        "Draw",
        new Set([ModifierCapability.Draws]),
      );
      const wrap = makeTestModifier(
        "wrap",
        "Wrap",
        new Set([ModifierCapability.TransformsData]),
      );
      pipeline.addModifier(draw);
      pipeline.addModifier(wrap);
      const ids = pipeline.getEntries().map((m) => m.name);
      expect(ids.indexOf("Wrap")).toBeLessThan(ids.indexOf("Draw"));
    });

    it("puts a step that reads the periodic cell before the step that ends it", () => {
      const pipeline = new ModifierPipeline();
      const cap = ModifierCapability;
      pipeline.addModifier(
        makeTestModifier("draw", "Draw", new Set([cap.Draws])),
      );
      pipeline.addModifier(
        makeTestModifier(
          "boundary",
          "Boundary",
          new Set([cap.TransformsData, cap.EndsPeriodicCell]),
        ),
      );
      pipeline.addModifier(makeTestModifier("bonds", "Create bonds"));
      pipeline.addModifier(
        makeTestModifier(
          "replicate",
          "Replicate",
          new Set([cap.TransformsData, cap.NeedsPeriodicCell]),
        ),
      );
      // Replicate tiles the cell, Boundary closes it, bonds see the cluster.
      expect(pipeline.getEntries().map((m) => m.name)).toEqual([
        "Replicate",
        "Boundary",
        "Create bonds",
        "Draw",
      ]);
    });

    it("refuses a drag that puts the cell's reader after the step that ends it", () => {
      const pipeline = new ModifierPipeline();
      const cap = ModifierCapability;
      const replicate = makeTestModifier(
        "replicate",
        "Replicate",
        new Set([cap.TransformsData, cap.NeedsPeriodicCell]),
      );
      const boundary = makeTestModifier(
        "boundary",
        "Boundary",
        new Set([cap.TransformsData, cap.EndsPeriodicCell]),
      );
      pipeline.addModifier(replicate);
      pipeline.addModifier(boundary);
      const names = () => pipeline.getEntries().map((m) => m.name);
      // Either side of the pair dragged past the other: the order stays.
      expect(pipeline.reorderEntry(replicate.id, 1)).toBe(false);
      expect(pipeline.reorderEntry(boundary.id, 0)).toBe(false);
      expect(names()).toEqual(["Replicate", "Boundary"]);
    });
  });

  describe("executionOrder", () => {
    it("runs pure transforms before draws even when listed after", () => {
      const draw = makeTestModifier(
        "draw",
        "Draw",
        new Set([ModifierCapability.Draws]),
      );
      const wrap = makeTestModifier(
        "wrap",
        "Wrap",
        new Set([ModifierCapability.TransformsData]),
      );
      const color = makeTestModifier(
        "color",
        "Color",
        new Set([ModifierCapability.TransformsData]),
      );
      // User reordered so wrap sits after draw in the array.
      const ordered = executionOrder([draw, wrap, color]);
      expect(ordered.map((m) => m.name)).toEqual(["Wrap", "Color", "Draw"]);
    });

    it("keeps dual-capability modifiers with the draws group", () => {
      const ribbon = makeTestModifier(
        "ribbon",
        "Cartoon",
        new Set([ModifierCapability.TransformsData, ModifierCapability.Draws]),
      );
      const wrap = makeTestModifier(
        "wrap",
        "Wrap",
        new Set([ModifierCapability.TransformsData]),
      );
      const ordered = executionOrder([ribbon, wrap]);
      expect(ordered.map((m) => m.name)).toEqual(["Wrap", "Cartoon"]);
    });

    it("runs a scoped geometry producer before a hide of the same selection", () => {
      const producer = makeTestModifier(
        "mask",
        "Select",
        new Set([ModifierCapability.ProducesSelection]),
      );
      const geometry = new Set([
        ModifierCapability.ProducesGeometry,
        ModifierCapability.ConsumesSelection,
      ]);
      const surface = makeTestModifier("surface", "Surface", geometry);
      surface.selectionScopeId = "mask";
      const unscoped = makeTestModifier("whole", "Whole", geometry);
      const hide = makeTestModifier(
        "hide",
        "Hide",
        new Set([
          ModifierCapability.ConsumesSelection,
          ModifierCapability.TransformsData,
        ]),
      );
      hide.selectionScopeId = "mask";
      const ordered = executionOrder([hide, unscoped, surface, producer]);
      // The scoped surface sees the frame its mask indexes; an unscoped one
      // still computes from the finished (hidden) frame.
      expect(ordered.map((m) => m.name)).toEqual([
        "Select",
        "Surface",
        "Hide",
        "Whole",
      ]);
    });

    it("runs selection producers before consuming transforms", () => {
      const producer = makeTestModifier(
        "producer",
        "Select",
        new Set([ModifierCapability.ProducesSelection]),
      );
      const hide = makeTestModifier(
        "hide",
        "Hide",
        new Set([
          ModifierCapability.ConsumesSelection,
          ModifierCapability.TransformsData,
        ]),
      );
      hide.selectionScopeId = "producer";
      const draw = makeTestModifier(
        "draw",
        "Draw",
        new Set([ModifierCapability.Draws]),
      );
      const ordered = executionOrder([draw, hide, producer]);
      expect(ordered.map((m) => m.name)).toEqual(["Select", "Hide", "Draw"]);
    });

    it("runs scoped derived producers after their upstream producer", () => {
      const base = makeTestModifier(
        "base",
        "Base",
        new Set([ModifierCapability.ProducesSelection]),
      );
      const invert = makeTestModifier(
        "invert",
        "Invert",
        new Set([
          ModifierCapability.ConsumesSelection,
          ModifierCapability.ProducesSelection,
        ]),
      );
      invert.selectionScopeId = "base";
      const ordered = executionOrder([invert, base]);
      expect(ordered.map((m) => m.name)).toEqual(["Base", "Invert"]);
    });

    it("runs manual Simulation cell before pure transforms so frame.box is set first", async () => {
      const { DrawBoxModifier } = await import("../../src/pipeline/draw_box");
      const drawBox = new DrawBoxModifier("draw-box", {
        lengths: [10, 10, 10],
        tilts: [0, 0, 0],
        origin: [0, 0, 0],
        pbc: [true, true, true],
      });
      const wrap = makeTestModifier(
        "wrap",
        "Wrap",
        new Set([ModifierCapability.TransformsData]),
      );
      const atoms = makeTestModifier(
        "atoms",
        "Particles",
        new Set([ModifierCapability.Draws]),
      );
      // UI list order: draws first, wrap last — compute must still inject box.
      const ordered = executionOrder([atoms, wrap, drawBox]);
      expect(ordered.map((m) => m.name)).toEqual([
        "Simulation cell",
        "Wrap",
        "Particles",
      ]);
    });
  });

  describe("restoreEntry", () => {
    it("appends under the given id, without placement by capability", () => {
      const pipeline = new ModifierPipeline();
      const draw = makeTestModifier(
        "x",
        "Draw",
        new Set([ModifierCapability.Draws]),
      );
      const slice = makeTestModifier("y", "Slice");
      pipeline.restoreEntry(draw, "Bravo");
      pipeline.restoreEntry(slice, "Alpha");
      expect(pipeline.getEntries().map((e) => e.id)).toEqual([
        "Bravo",
        "Alpha",
      ]);
    });

    it("refuses an id already in the list", () => {
      const pipeline = new ModifierPipeline();
      pipeline.restoreEntry(makeTestModifier("x"), "Alpha");
      expect(() =>
        pipeline.restoreEntry(makeTestModifier("y"), "Alpha"),
      ).toThrow(/"Alpha"/);
    });
  });
});
