import {
  type Mesh,
  NullEngine,
  Scene,
  type StandardMaterial,
  VertexBuffer,
} from "@babylonjs/core";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it, rstest } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { VectorFieldModifier } from "../../src/modifiers/VectorFieldModifier";
import { OverlayManager } from "../../src/overlays/overlay_manager";
import { VectorFieldOverlay } from "../../src/overlays/vector_field";
import { createDefaultContext } from "../../src/pipeline/types";
import { logger } from "../../src/utils/logger";

describe("VectorFieldModifier", () => {
  it("invalidates the cache on each drawing or position change", () => {
    const modifier = new VectorFieldModifier();
    for (const patch of [
      { maxArrows: 100 },
      { color: "#00ff00" },
      { shaftRadius: 0.1 },
      { xCol: "xu" },
      { yCol: "yu" },
      { zCol: "zu" },
    ]) {
      const before = modifier.getCacheKey();
      modifier.updateConfig(patch);
      expect(modifier.getCacheKey()).not.toBe(before);
    }
  });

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
