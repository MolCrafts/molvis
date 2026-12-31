import {
  Color4,
  NullEngine,
  Scene,
  type StandardMaterial,
  VertexBuffer,
} from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, it } from "@rstest/core";
import { Arrow2DOverlay } from "../../src/overlays/arrow2d";
import { Arrow3DOverlay } from "../../src/overlays/arrow3d";
import type { Vec3 } from "../../src/overlays/types";

const from: Vec3 = [1, 2, 3];
const to: Vec3 = [2, 4, 6];

let scene: Scene;
beforeEach(() => {
  scene = new Scene(new NullEngine());
});
afterEach(() => {
  scene.getEngine().dispose();
});

for (const Arrow of [Arrow2DOverlay, Arrow3DOverlay]) {
  describe(Arrow.name, () => {
    it("renders short and long hex in either case as the same RGB", () => {
      const arrow = Arrow.create(scene, { from, to, color: "#f44" });
      for (const color of [
        undefined,
        "#F44",
        "#ff4444",
        "#FF4444",
        "ff4444",
        "#ff4444ff",
        "#FF4444FF",
        "#fF444480",
      ]) {
        if (color) arrow.update({ color });
        expect(scene.meshes.length).toBeGreaterThan(0);
        for (const mesh of scene.meshes) {
          const rgb =
            arrow.type === "arrow2d"
              ? mesh.getVerticesData(VertexBuffer.ColorKind)!.slice(0, 3)
              : (mesh.material as StandardMaterial).diffuseColor.asArray();
          expect(rgb[0]).toBe(1);
          expect(rgb[1]).toBeCloseTo(68 / 255);
          expect(rgb[2]).toBeCloseTo(68 / 255);
        }
      }
    });

    it("accepts an opaque CSS hex color from Babylon Color4 on creation", () => {
      const color = new Color4(1, 68 / 255, 68 / 255, 1).toHexString();
      Arrow.create(scene, { from, to, color });
      expect(scene.meshes.length).toBeGreaterThan(0);
    });

    const invalid: [string, unknown][] = [
      ...["red", "#12", "#gggggg", "", "#12fg45"].map(
        (color): [string, string] => ["color", color],
      ),
      ["color", "#ff4444f"],
      ["color", "#ff4444fg"],
      ["color", "#ff4444fff"],
      ["from", undefined],
      ["from", [1, 2]],
      ["from", [1, NaN, 2]],
      ["from", [1, "2", 3]],
      ["to", [0, 1, 2, 3]],
      ["to", [0, 1, Infinity]],
      ["to", new Array(3)],
    ];
    if (Arrow === Arrow2DOverlay) {
      invalid.push(
        ["strokeWidth", 0],
        ["strokeWidth", -1],
        ["strokeWidth", Infinity],
        ["headSize", NaN],
      );
    } else {
      invalid.push(
        ["shaftRadius", 0],
        ["shaftRadius", NaN],
        ["headRadius", -1],
        ["headRatio", -0.1],
        ["headRatio", 1.1],
        ["headRatio", NaN],
        ["opacity", -0.1],
        ["opacity", 1.1],
        ["opacity", Infinity],
      );
    }

    it("rejects invalid input before creating any scene resources", () => {
      for (const [field, value] of invalid) {
        const message = field === "color" ? JSON.stringify(value) : field;
        expect(() => Arrow.create(scene, { from, to, [field]: value })).toThrow(
          message,
        );
        expect(scene.meshes).toHaveLength(0);
        expect(scene.materials).toHaveLength(0);
        expect(scene.transformNodes).toHaveLength(0);
      }
    });

    it("leaves the hidden arrow intact after a rejected update", () => {
      const arrow = Arrow.create(scene, { from, to });
      arrow.visible = false;
      const props = structuredClone(arrow.props);
      const meshes = [...scene.meshes];
      const materials = [...scene.materials];
      for (const [field, value] of invalid) {
        expect(() => arrow.update({ name: "changed", [field]: value })).toThrow(
          field,
        );
        expect(arrow.props).toEqual(props);
        expect(arrow.visible).toBe(false);
        expect(scene.meshes).toHaveLength(meshes.length);
        expect(scene.materials).toHaveLength(materials.length);
        for (const mesh of meshes) {
          expect(mesh.isDisposed()).toBe(false);
          expect(mesh.isEnabled()).toBe(false);
        }
        for (const mat of materials)
          expect(scene.materials.includes(mat)).toBe(true);
      }
    });

    it("keeps a hidden arrow hidden through zero length and back", () => {
      const arrow = Arrow.create(scene, { from, to });
      arrow.visible = false;
      arrow.update({ to: from });
      expect(arrow.visible).toBe(false);
      expect(scene.meshes).toHaveLength(0);
      expect(
        scene.transformNodes[0]
          .computeWorldMatrix(true)
          .m.every(Number.isFinite),
      ).toBe(true);
      arrow.update({ to });
      expect(arrow.visible).toBe(false);
      expect(scene.meshes.length).toBeGreaterThan(0);
      for (const mesh of scene.meshes) expect(mesh.isEnabled()).toBe(false);
    });
  });
}

it("accepts both limits of headRatio and opacity without zero-height parts", () => {
  const arrow = Arrow3DOverlay.create(scene, {
    from,
    to,
    headRatio: 0,
    opacity: 0,
  });
  expect(scene.meshes).toHaveLength(1);
  expect(scene.meshes[0].material?.alpha).toBe(0);
  arrow.update({ headRatio: 1, opacity: 1 });
  expect(scene.meshes).toHaveLength(1);
  expect(scene.meshes[0].material?.alpha).toBe(1);
});
