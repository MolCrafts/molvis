import { readFileSync } from "node:fs";
import { NullEngine, Scene } from "@babylonjs/core";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { afterEach, beforeEach, describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { EventEmitter } from "../../src/events";
import { readFrames } from "../../src/io/reader";
import { SelectModifier } from "../../src/modifiers/SelectModifier";
import { VectorFieldModifier } from "../../src/modifiers/VectorFieldModifier";
import { OverlayManager } from "../../src/overlays/overlay_manager";
import type { VectorFieldOverlay } from "../../src/overlays/vector_field";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import { createDefaultContext, SelectionMask } from "../../src/pipeline/types";

function forces(omit?: string): Frame {
  const frame = new Frame();
  const atoms = new Block();
  const columns = {
    x: [1, 2, 3, 4, 5],
    y: [0, NaN, 0, 0, 0],
    z: [0, 0, 0, 0, 0],
    fx: [10, 20, 30, 40, 50],
    fy: [1, 2, 3, 4, 5],
    fz: [0, 0, Infinity, 0, 0],
  };
  for (const [key, values] of Object.entries(columns)) {
    if (key !== omit) atoms.set(key, Float64Array.from(values));
  }
  frame.set("atoms", atoms);
  return frame;
}

describe("VectorFieldModifier", () => {
  let app: MolvisApp;
  let field: VectorFieldModifier;
  let selectionSet: Map<string, SelectionMask>;

  beforeEach(() => {
    const scene = new Scene(new NullEngine());
    selectionSet = new Map();
    app = {
      scene,
      overlayManager: new OverlayManager(scene),
      events: new EventEmitter(),
      get selectionSet() {
        return selectionSet;
      },
    } as unknown as MolvisApp;
    field = new VectorFieldModifier();
  });

  afterEach(() => {
    app.overlayManager.dispose();
    app.scene.getEngine().dispose();
  });

  function draw(frame: Frame, selection?: SelectionMask) {
    const ctx = createDefaultContext(frame, app);
    if (selection) ctx.currentSelection = selection;
    field.apply(frame, ctx);
    for (const effect of ctx.postRenderEffects) effect();
  }

  function overlay() {
    expect(app.overlayManager.size).toBe(1);
    return app.overlayManager.list()[0] as VectorFieldOverlay;
  }

  it("draws radial vectors for all 8 silicon sites, then 2 selected sites, then none", async () => {
    const cif = readFileSync(
      new URL("../fixtures/si_cod_9011998.cif", import.meta.url),
      "utf8",
    );
    const [cell] = readFrames(cif, "silicon.cif");
    field.updateConfig({ vxCol: "x", vyCol: "y", vzCol: "z", scale: 0.1 });
    const pipeline = new ModifierPipeline();
    const select = new SelectModifier("sites", [2, 6]);
    pipeline.addModifier(select);
    pipeline.addModifier(field);
    pipeline.on("computed", ({ context }) => {
      selectionSet = context.selectionSet;
      field.applyVisibility(app, field.enabled);
      for (const effect of context.postRenderEffects) effect();
    });

    await pipeline.compute(0, app, "full", cell);
    const arrows = overlay();
    const all = arrows.props.positions;
    expect(all).toHaveLength(8 * 3);
    pipeline.setSelectionScope(field.id, select.id);
    await pipeline.compute(0, app, "full", cell);
    expect(overlay()).toBe(arrows);
    const selected = [...all.slice(6, 9), ...all.slice(18, 21)];
    expect([...arrows.props.positions]).toEqual(selected);
    expect([...arrows.props.vectors]).toEqual(selected);

    select.setManualSelection([]);
    await pipeline.compute(0, app, "full", cell);
    expect(app.overlayManager.size).toBe(0);
    expect(app.scene.meshes).toHaveLength(0);

    select.setManualSelection([2]);
    await pipeline.compute(0, app, "full", cell);
    expect(overlay().props.positions).toHaveLength(3);
    select.enabled = false;
    await pipeline.compute(0, app, "full", cell);
    expect(app.overlayManager.size).toBe(0);
    cell.free();
  });

  it("skips invalid positions and forces before limiting the selected arrows", () => {
    const frame = forces();
    draw(frame);
    expect([...overlay().props.positions]).toEqual([1, 0, 0, 4, 0, 0, 5, 0, 0]);
    expect([...overlay().props.vectors]).toEqual([
      10, 1, 0, 40, 4, 0, 50, 5, 0,
    ]);
    field.updateConfig({ maxArrows: 1 });
    draw(frame, SelectionMask.fromIndices(5, [1, 2, 3, 4]));
    expect([...overlay().props.positions]).toEqual([4, 0, 0]);
    expect([...overlay().props.vectors]).toEqual([40, 4, 0]);
    draw(frame, SelectionMask.fromIndices(5, [1, 2]));
    expect(app.overlayManager.size).toBe(0);
    frame.free();
  });

  it("includes new rows after frame expansion only for an unscoped all-atoms mask", () => {
    const frame = forces();
    draw(frame, SelectionMask.all(2));
    expect(overlay().props.positions).toHaveLength(9);
    field.selectionScopeId = "original";
    draw(frame, SelectionMask.all(2));
    expect([...overlay().props.positions]).toEqual([1, 0, 0]);
    frame.free();
  });

  it("clears previous arrows for missing columns or atoms and recovers on valid frames", () => {
    const valid = forces();
    for (const missing of [forces("fx"), forces("z"), new Frame()]) {
      draw(valid);
      expect(app.overlayManager.size).toBe(1);
      draw(missing);
      expect(app.overlayManager.size).toBe(0);
      expect(app.scene.meshes).toHaveLength(0);
      missing.free();
    }
    valid.free();
  });

  it("hides and restores both meshes and cancels pending draws on removal", () => {
    const pipeline = new ModifierPipeline();
    pipeline.addModifier(field);
    const frame = forces();
    draw(frame);
    field.applyVisibility(app, false);
    expect(app.scene.meshes.map((m) => m.isEnabled())).toEqual([false, false]);
    field.applyVisibility(app, true);
    expect(app.scene.meshes.map((m) => m.isEnabled())).toEqual([true, true]);

    const ctx = createDefaultContext(frame, app);
    field.apply(frame, ctx);
    pipeline.removeEntry(field.id);
    for (const effect of ctx.postRenderEffects) effect();
    expect(app.overlayManager.size).toBe(0);
    expect(app.scene.meshes).toHaveLength(0);
    frame.free();
  });

  it("keys the overlay by its scope, coordinate columns and drawing settings", () => {
    for (const patch of [
      { xCol: "xu" },
      { yCol: "yu" },
      { zCol: "zu" },
      { color: "#ff8844" },
      { maxArrows: 2 },
      { shaftRadius: 0.12 },
    ]) {
      const before = field.getCacheKey();
      field.updateConfig(patch);
      expect(field.getCacheKey()).not.toBe(before);
    }
    const unscoped = field.getCacheKey();
    field.selectionScopeId = "sites";
    expect(field.getCacheKey()).not.toBe(unscoped);
  });
});
