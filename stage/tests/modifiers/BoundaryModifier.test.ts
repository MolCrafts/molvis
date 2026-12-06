import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { toDomainUint } from "@molcrafts/molvis-core";
import { BoundaryModifier } from "../../src/modifiers/BoundaryModifier";
import { ComputeBondsModifier } from "../../src/modifiers/ComputeBondsModifier";
import { ParamError } from "../../src/pipeline/param_schema";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import { createDefaultContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";

/** A P1 crystal cell (4 Å cube): Na at the corner, Cl at the centre. */
function crystal(): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", Float64Array.from([0, 2]));
  atoms.set("y", Float64Array.from([0, 2]));
  atoms.set("z", Float64Array.from([0, 2]));
  atoms.set("element", ["Na", "Cl"]);
  frame.set("atoms", atoms);
  frame.setMeta("symops", ["x,y,z"]);
  frame.box = new Box(
    Cell.lengths(new Float64Array([4, 4, 4])),
    new Float64Array([0, 0, 0]),
    [true, true, true],
  );
  return frame;
}

/** {@link crystal} with the bonds block a file can ship. */
function bondedCrystal(): Frame {
  const frame = crystal();
  const bonds = new Block();
  bonds.set("atomi", toDomainUint([0]));
  bonds.set("atomj", toDomainUint([1]));
  frame.set("bonds", bonds);
  return frame;
}

function names(pipeline: ModifierPipeline): string[] {
  return pipeline.modifiers().map((m) => m.name);
}

describe("Boundary and Create bonds keep their order", () => {
  it("a Boundary added after Create bonds goes above it", () => {
    const pipeline = new ModifierPipeline();
    pipeline.addModifier(new ComputeBondsModifier());
    pipeline.addModifier(new BoundaryModifier());
    const order = names(pipeline);
    expect(order.indexOf("Boundary")).toBeLessThan(
      order.indexOf("Create bonds"),
    );
  });

  it("a Create bonds added goes below a Boundary dragged under the draws", () => {
    const pipeline = new ModifierPipeline();
    const boundary = new BoundaryModifier();
    pipeline.addModifier(new ComputeBondsModifier());
    pipeline.addModifier(boundary);
    // Drag Boundary to the bottom (below the draws), then add a second
    // Create bonds: it must still land under Boundary.
    expect(
      pipeline.reorderEntry(boundary.id, pipeline.getEntries().length - 1),
    ).toBe(false);
    const first = pipeline.modifiers().find((m) => m.name === "Create bonds");
    if (!first) throw new Error("Create bonds missing");
    pipeline.removeEntry(first.id);
    expect(
      pipeline.reorderEntry(boundary.id, pipeline.getEntries().length - 1),
    ).toBe(true);
    pipeline.addModifier(new ComputeBondsModifier());
    const order = names(pipeline);
    expect(order.indexOf("Create bonds")).toBeGreaterThan(
      order.indexOf("Boundary"),
    );
  });

  it("refuses a drag that puts Create bonds above Boundary", () => {
    const pipeline = new ModifierPipeline();
    const boundary = new BoundaryModifier();
    const bonds = new ComputeBondsModifier();
    pipeline.addModifier(boundary);
    pipeline.addModifier(bonds);
    const before = names(pipeline);
    const boundaryAt = pipeline.getEntries().indexOf(boundary);
    expect(pipeline.reorderEntry(bonds.id, boundaryAt)).toBe(false);
    expect(
      pipeline.reorderEntry(boundary.id, pipeline.getEntries().indexOf(bonds)),
    ).toBe(false);
    expect(names(pipeline)).toEqual(before);
  });
});

describe("Boundary on a frame that already has bonds", () => {
  it("draws a crystal of atoms alone and reports nothing", () => {
    const boundary = new BoundaryModifier();
    const frame = crystal();
    const context = createDefaultContext(frame, {} as MolecularObject);
    expect(boundary.validate(frame, context).valid).toBe(true);
    expect(boundary.skipReason).toBeNull();
    expect(boundary.apply(frame, context).get("atoms").nRows).toBe(9); // 8 Na corners + Cl
  });

  it("is skipped with a reason instead of failing the pass", () => {
    const boundary = new BoundaryModifier();
    const frame = bondedCrystal();
    const context = createDefaultContext(frame, {} as MolecularObject);
    // molrs refuses the block: running it would fail the whole pass.
    expect(() => boundary.apply(frame, context)).toThrow();
    const result = boundary.validate(frame, context);
    expect(result.valid).toBe(false);
    expect(result.errors?.[0]).toContain("'bonds'");
    expect(boundary.skipReason).toContain("'bonds'");
    // Not auto-attached to a file it would only skip.
    expect(boundary.matches(frame)).toBe(false);
    expect(boundary.matches(crystal())).toBe(true);
  });
});

describe("Boundary reach is saved with the project", () => {
  it("declares its reach as a parameter", () => {
    expect(new BoundaryModifier().params()).toEqual({ reach: 0.01 });
  });

  it("round-trips through its params", () => {
    const saved = new BoundaryModifier();
    saved.reach = 0.75;
    const restored = new BoundaryModifier();
    expect(restored.restoreParams(saved.params())).toEqual([]);
    expect(restored.reach).toBe(0.75);
  });

  it("keeps its reach on an invalid record", () => {
    const boundary = new BoundaryModifier();
    boundary.reach = 0.5;
    for (const reach of [-1, "1", null, Number.NaN]) {
      expect(boundary.restoreParams({ reach })).toHaveLength(1);
      expect(boundary.reach).toBe(0.5);
      expect(() => boundary.setParams({ reach })).toThrow(ParamError);
      expect(boundary.reach).toBe(0.5);
    }
  });
});
