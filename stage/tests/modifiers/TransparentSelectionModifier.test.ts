import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { toDomainUint } from "@molcrafts/molvis-core";
import { TransparentSelectionModifier } from "../../src/modifiers/TransparentSelectionModifier";
import { createDefaultContext, SelectionMask } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";

function makeFrame(elements: string[]): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", new Float64Array(elements.length));
  atoms.set("y", new Float64Array(elements.length));
  atoms.set("z", new Float64Array(elements.length));
  atoms.set("element", elements);
  frame.set("atoms", atoms);
  return frame;
}

describe("TransparentSelectionModifier", () => {
  // `context.app` is only touched inside the post-render effect, which these
  // tests queue but never run — the seam just has to exist.
  const mockApp = {} as MolecularObject;

  it("restores selection opacity and keeps it when an old record omits it", () => {
    const source = new TransparentSelectionModifier();
    source.opacity = 0.085;
    const restored = new TransparentSelectionModifier();
    expect(restored.restoreParams(source.params())).toEqual([]);
    expect(restored.restoreParams({})).toEqual([]);
    expect(restored.opacity).toBe(0.085);
    // Out of range: reported and dropped, the restored opacity kept.
    expect(restored.restoreParams({ opacity: 2 })).toEqual([
      "opacity: must be <= 1, got 2",
    ]);
    expect(restored.opacity).toBe(0.085);
  });

  it("refuses an opacity outside [0, 1] when set", () => {
    const mod = new TransparentSelectionModifier();
    mod.setParams({ opacity: 0.5 });
    expect(mod.opacity).toBe(0.5);
    expect(() => mod.setParams({ opacity: -0.1 })).toThrow(
      /opacity: must be >= 0/,
    );
    expect(mod.opacity).toBe(0.5);
  });

  it("should pass through when selection is empty", () => {
    const mod = new TransparentSelectionModifier();
    const frame = makeFrame(["C", "O"]);
    const ctx = createDefaultContext(frame, mockApp);
    // Default context has all atoms selected; set to none for this test
    ctx.currentSelection = SelectionMask.none(2);
    expect(mod.apply(frame, ctx)).toBe(frame);
    expect(ctx.postRenderEffects).toHaveLength(0);
  });

  it("should register a post-render effect for selected atoms", () => {
    const mod = new TransparentSelectionModifier();
    mod.opacity = 0.25;

    const frame = makeFrame(["C", "O", "N"]);
    const ctx = createDefaultContext(frame, mockApp);
    ctx.currentSelection = SelectionMask.fromIndices(3, [1]);
    const result = mod.apply(frame, ctx);

    // Frame is returned unchanged — GPU alpha is patched via postRenderEffect
    expect(result).toBe(frame);
    expect(ctx.postRenderEffects).toHaveLength(1);
  });

  it("should expose selectedCount after apply", () => {
    const mod = new TransparentSelectionModifier();
    mod.opacity = 0.4;

    const frame = makeFrame(["C", "O", "N"]);
    const ctx = createDefaultContext(frame, mockApp);
    ctx.currentSelection = SelectionMask.fromIndices(3, [0, 2]);
    mod.apply(frame, ctx);

    expect(mod.selectedCount).toBe(2);
    expect(mod.opacity).toBe(0.4);
  });

  it("should preserve frame when bonds present", () => {
    const frame = makeFrame(["C", "O"]);
    const bonds = new Block();
    bonds.set("atomi", toDomainUint([0]));
    bonds.set("atomj", toDomainUint([1]));
    frame.set("bonds", bonds);

    const mod = new TransparentSelectionModifier();
    const ctx = createDefaultContext(frame, mockApp);
    ctx.currentSelection = SelectionMask.fromIndices(2, [0]);
    const result = mod.apply(frame, ctx);

    expect(result).toBe(frame);
    expect(result.has("bonds")).toBe(true);
  });

  it("should report selectedCount 0 before first apply", () => {
    const mod = new TransparentSelectionModifier();
    expect(mod.selectedCount).toBe(0);
  });
});
