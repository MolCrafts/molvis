import {
  Camera,
  FreeCamera,
  NullEngine,
  Scene,
  Vector3,
} from "@babylonjs/core";
import type { AdvancedDynamicTexture, Control } from "@babylonjs/gui";
import { expect, it } from "@rstest/core";
import { TextLabelOverlay } from "../../src/overlays/text_label";

it.each([Camera.PERSPECTIVE_CAMERA, Camera.ORTHOGRAPHIC_CAMERA])(
  "clips text and background controls while respecting hidden overlays (mode %i)",
  (mode) => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    scene.useRightHandedSystem = true;
    const camera = new FreeCamera("camera", Vector3.Zero(), scene);
    camera.mode = mode;
    camera.rotation.y = 0;
    camera.minZ = 1;
    camera.maxZ = 10;
    camera.fov = Math.PI / 2;
    camera.orthoLeft = -4;
    camera.orthoRight = 4;

    const controls: Control[] = [];
    const texture = {
      addControl: (control: Control) => controls.push(control),
      removeControl() {},
    } as unknown as AdvancedDynamicTexture;
    const labels = [4, Number.NaN, 0.5, 11, -4, -4].map((z, i) =>
      TextLabelOverlay.create(
        scene,
        {
          text: String(i),
          position: [1, 0, -z],
          background: i === 0 ? "black" : null,
        },
        texture,
      ),
    );
    try {
      labels[5].visible = false;
      for (const label of labels) label.updateScreenPositions();
      expect(controls.map((c) => c.isVisible)).toEqual([
        true,
        false,
        false,
        false,
        false,
        false,
      ]);
      const size =
        mode === Camera.PERSPECTIVE_CAMERA
          ? engine.getRenderHeight()
          : engine.getRenderWidth();
      expect(controls[0].leftInPixels).toBeCloseTo(size / 8);

      labels[2].syncToAtomPosition(0, 0, -camera.minZ);
      labels[3].syncToAtomPosition(0, 0, -camera.maxZ);
      labels[2].updateScreenPositions();
      labels[3].updateScreenPositions();
      expect(controls[2].isVisible).toBe(true);
      expect(controls[3].isVisible).toBe(true);

      camera.rotation.y = Math.PI;
      for (const label of labels) label.updateScreenPositions();
      expect(controls.map((c) => c.isVisible)).toEqual([
        false,
        false,
        false,
        false,
        true,
        false,
      ]);
    } finally {
      for (const label of labels) label.dispose();
      engine.dispose();
    }
  },
);
