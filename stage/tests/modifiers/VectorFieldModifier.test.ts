import { readFileSync } from "node:fs";
import {
  type Mesh,
  NullEngine,
  Scene,
  type StandardMaterial,
  VertexBuffer,
} from "@babylonjs/core";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  rstest,
} from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { EventEmitter } from "../../src/events";
import { readFrames } from "../../src/io/reader";
import { DeleteSelectedModifier } from "../../src/modifiers/DeleteSelectedModifier";
import { ExpressionSelectionModifier } from "../../src/modifiers/ExpressionSelectionModifier";
import { HideSelectionModifier } from "../../src/modifiers/HideSelectionModifier";
import { SelectModifier } from "../../src/modifiers/SelectModifier";
import { VectorFieldModifier } from "../../src/modifiers/VectorFieldModifier";
import { OverlayManager } from "../../src/overlays/overlay_manager";
import { VectorFieldOverlay } from "../../src/overlays/vector_field";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import { createDefaultContext, SelectionMask } from "../../src/pipeline/types";
import { logger } from "../../src/utils/logger";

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

  function renderingPipeline() {
    const pipeline = new ModifierPipeline();
    pipeline.on("computed", ({ context }) => {
      selectionSet = context.selectionSet;
      for (const step of pipeline.modifiers()) {
        step.applyVisibility(app, step.enabled);
      }
      for (const effect of context.postRenderEffects) effect();
    });
    return pipeline;
  }

  for (const Filter of [HideSelectionModifier, DeleteSelectedModifier]) {
    it(`keeps arrows on selected atoms after ${Filter.name} compacts rows`, async () => {
      const frame = new Frame();
      const atoms = new Block();
      atoms.set("id", BigUint64Array.of(71n, 12n, 80n, 30n));
      atoms.set("x", Float64Array.of(1, 2, 3, 4));
      atoms.set("y", new Float64Array(4));
      atoms.set("z", new Float64Array(4));
      frame.set("atoms", atoms);
      field.updateConfig({ vxCol: "x", vyCol: "y", vzCol: "z" });
      const pipeline = renderingPipeline();
      const removed = new SelectModifier("removed", [1]);
      const sites = new SelectModifier("sites", []);
      const filter = new Filter();
      for (const step of [removed, sites, filter, field]) {
        pipeline.addModifier(step);
      }
      pipeline.setSelectionScope(filter.id, removed.id);
      pipeline.setSelectionScope(field.id, sites.id);

      const results = [];
      for (const rows of [[0], [1], [2], [3], [0, 1, 3], [], null]) {
        if (rows) sites.setManualSelection(rows);
        else pipeline.setSelectionScope(field.id, null);
        const filtered = await pipeline.compute(0, app, "full", frame);
        results.push(
          app.overlayManager.size
            ? [...overlay().props.positions].filter((_, i) => i % 3 === 0)
            : [],
        );
        if (filtered !== frame) filtered.free();
      }
      frame.free();
      expect(results).toEqual([[1], [], [3], [4], [1, 4], [], [1, 3, 4]]);
    });
  }

  for (const action of ["remove", "clear"]) {
    it(`does not resurrect arrows after ${action} during an earlier step`, async () => {
      const frame = forces();
      const pipeline = renderingPipeline();
      pipeline.addModifier(new SelectModifier("sites", [0]));
      pipeline.addModifier(field);
      await pipeline.compute(0, app, "full", frame);
      expect(app.overlayManager.size).toBe(1);

      // compute has captured the execution order and yielded at Select.apply.
      const pending = pipeline.compute(0, app, "position", frame);
      if (action === "remove") pipeline.removeEntry(field.id);
      else pipeline.clear();
      expect(app.overlayManager.size).toBe(0);
      await pending;
      const afterRemoval = [app.overlayManager.size, app.scene.meshes.length];

      pipeline.addModifier(field);
      await pipeline.compute(0, app, "full", frame);
      frame.free();
      expect(app.overlayManager.size).toBe(1);
      expect(afterRemoval).toEqual([0, 0]);
    });
  }

  it("clears arrows when a skipped scope shares its ID with another selection's name", async () => {
    const pipeline = renderingPipeline();
    const sites = new SelectModifier("sites", [0]);
    pipeline.addModifier(sites);
    pipeline.addModifier(
      new ExpressionSelectionModifier("other", "", sites.id),
    );
    pipeline.addModifier(field);
    pipeline.setSelectionScope(field.id, sites.id);
    const valid = forces();
    const missing = forces("fx");
    const counts = [];
    for (const frame of [valid, missing]) {
      for (const invalid of [false, true]) {
        sites.enabled = true;
        sites.setManualSelection([0]);
        await pipeline.compute(0, app, "full", valid);
        counts.push(app.overlayManager.size);
        if (invalid) sites.setManualSelection([99]);
        else sites.enabled = false;
        await pipeline.compute(0, app, "full", frame);
        counts.push(app.overlayManager.size);
      }
    }
    valid.free();
    missing.free();
    expect(counts).toEqual([1, 0, 1, 0, 1, 0, 1, 0]);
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

describe("VectorFieldModifier sampling", () => {
  it("rejects invalid limits on construction and before applying a patch", () => {
    const modifier = new VectorFieldModifier();
    for (const maxArrows of [-1, 1.2, Number.NaN, Infinity]) {
      expect(() => new VectorFieldModifier("vf", { maxArrows })).toThrow(
        /maxArrows/,
      );
      expect(() => modifier.updateConfig({ maxArrows, scale: 2 })).toThrow(
        /maxArrows/,
      );
    }
    expect(modifier.config.maxArrows).toBe(5000);
    expect(modifier.config.scale).toBe(1);
  });

  it("warns on sampling or invalid rows and updates the same overlay", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([1, 2, 3]));
    atoms.set("y", new Float64Array(3));
    atoms.set("z", new Float64Array(3));
    atoms.set("fx", new Float64Array([1, Number.NaN, 1]));
    frame.set("atoms", atoms);
    const scene = new Scene(new NullEngine());
    const overlayManager = new OverlayManager(scene);
    const app = {
      scene,
      overlayManager,
      events: { emit() {} },
    } as unknown as MolvisApp;
    const modifier = new VectorFieldModifier("vf", {
      vxCol: "x",
      vyCol: "y",
      vzCol: "z",
      maxArrows: 1,
      colorMode: "uniform",
      color: "#ff0000",
    });
    const warn = rstest.spyOn(logger, "warn").mockImplementation(() => {});
    function draw() {
      const context = createDefaultContext(frame, app);
      modifier.apply(frame, context);
      for (const effect of context.postRenderEffects) effect();
    }
    try {
      draw();
      const overlay = overlayManager.list()[0];
      if (!(overlay instanceof VectorFieldOverlay))
        throw new Error("Missing vector field");
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("1 of 3"));
      modifier.updateConfig({
        maxArrows: 3,
        color: "#00ff00",
        shaftRadius: 0.1,
      });
      draw();
      expect(overlayManager.size).toBe(1);
      expect(overlayManager.list()[0]).toBe(overlay);
      expect(overlay.drawnCount).toBe(3);
      expect(overlay.props.shaftRadius).toBe(0.1);
      for (const mesh of scene.meshes as Mesh[]) {
        // A red material left from creation would multiply the green channel by zero.
        expect((mesh.material as StandardMaterial).diffuseColor.g).toBe(1);
        const colors = mesh
          .getVertexBuffer(VertexBuffer.ColorInstanceKind)
          ?.getData();
        expect(colors).toEqual(
          new Float32Array([0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1]),
        );
      }
      expect(warn).toHaveBeenCalledTimes(1);
      modifier.updateConfig({ vxCol: "fx" });
      draw();
      expect(overlay.drawnCount).toBe(2);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("2 of 3"));
    } finally {
      warn.mockRestore();
      overlayManager.dispose();
      scene.getEngine().dispose();
      frame.free();
    }
  });
});
