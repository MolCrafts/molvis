import {
  type Mesh,
  NullEngine,
  Scene,
  type StandardMaterial,
  VertexBuffer,
} from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, it } from "@rstest/core";
import {
  type PointMarker,
  PointMarkersOverlay,
} from "../../src/overlays/point_markers";

describe("PointMarkersOverlay", () => {
  let scene: Scene;

  beforeEach(() => {
    scene = new Scene(new NullEngine());
  });

  afterEach(() => {
    scene.getEngine().dispose();
  });

  it("shares a unit sphere and one unlit material across trajectory frames", () => {
    const points = Array.from(
      { length: 5000 },
      (_, i): PointMarker => ({ position: [i, 2, -3] }),
    );
    const overlay = PointMarkersOverlay.create(scene, { points });
    const mesh = scene.meshes[0] as Mesh;
    const geometry = mesh.geometry;
    const material = mesh.material as StandardMaterial;
    expect(mesh.isPickable).toBe(false);
    expect(material.disableLighting).toBe(true);
    expect(material.emissiveColor.asArray()).toEqual([1, 1, 1]);
    expect(material.alpha).toBe(0.95);
    expect(mesh.thinInstanceCount).toBe(5000);
    expect(mesh.getBoundingInfo().maximum.x).toBeCloseTo(4999.35);

    overlay.visible = false;
    for (let frame = 1; frame <= 10; frame++) {
      points[4999] = { position: [5000 + frame, 1, 2] };
      overlay.update({ points });
      expect(scene.meshes).toHaveLength(1);
      expect(scene.materials).toHaveLength(1);
      expect(scene.getGeometries()).toHaveLength(1);
      expect(scene.meshes[0]).toBe(mesh);
      expect(mesh.material).toBe(material);
      expect(mesh.geometry).toBe(geometry);
      expect(mesh.thinInstanceCount).toBe(5000);
      expect(mesh.getBoundingInfo().maximum.x).toBeCloseTo(5000.35 + frame);
      expect(mesh.isEnabled()).toBe(false);
    }
    expect(overlay.visible).toBe(false);
    overlay.visible = true;
    expect(mesh.isEnabled()).toBe(true);

    overlay.dispose();
    expect(scene.meshes).toHaveLength(0);
    expect(scene.materials).toHaveLength(0);
    expect(scene.getGeometries()).toHaveLength(0);
  });

  it("keeps transforms and colors aligned through invalid, fewer and empty points", () => {
    const overlay = PointMarkersOverlay.create(scene, {
      points: [
        { position: [1, 2, 3], radius: 2, color: "#ff8000" },
        { position: [4, Number.NaN, 6] },
        { position: [-1, 0, 4] },
        { position: [Number.POSITIVE_INFINITY, 0, 0] },
      ],
      radius: 0.5,
      color: "00ff00",
      opacity: 0.25,
    });
    const mesh = scene.meshes[0] as Mesh;
    const colors = () =>
      mesh.getVertexBuffer(VertexBuffer.ColorInstanceKind)?.getData();
    expect(mesh.thinInstanceCount).toBe(2);
    const [first, second] = mesh.thinInstanceGetWorldMatrices();
    expect(first.getTranslation().asArray()).toEqual([1, 2, 3]);
    expect([first.m[0], first.m[5], first.m[10]]).toEqual([2, 2, 2]);
    expect(second.getTranslation().asArray()).toEqual([-1, 0, 4]);
    expect([second.m[0], second.m[5], second.m[10]]).toEqual([0.5, 0.5, 0.5]);
    expect(colors()).toEqual(
      new Float32Array([1, 128 / 255, 0, 1, 0, 1, 0, 1]),
    );
    expect(mesh.material?.alpha).toBe(0.25);

    overlay.update({ points: [{ position: [7, 8, 9] }] });
    expect(mesh.thinInstanceCount).toBe(1);
    const [only] = mesh.thinInstanceGetWorldMatrices();
    expect(only.getTranslation().asArray()).toEqual([7, 8, 9]);
    expect(only.m[0]).toBeCloseTo(0.35);
    expect(colors()).toEqual(new Float32Array([1, 102 / 255, 68 / 255, 1]));
    expect(mesh.material?.alpha).toBe(0.95);

    overlay.update({
      points: [{ position: [9, 8, 7], color: "#0000ff" }],
      opacity: 0,
    });
    expect(
      mesh.thinInstanceGetWorldMatrices()[0].getTranslation().asArray(),
    ).toEqual([9, 8, 7]);
    expect(colors()).toEqual(new Float32Array([0, 0, 1, 1]));
    expect(mesh.material?.alpha).toBe(0);

    overlay.update({ points: [] });
    expect(mesh.thinInstanceCount).toBe(0);
    expect(mesh.isEnabled()).toBe(false);
    overlay.visible = true;
    expect(mesh.isEnabled()).toBe(false);
    overlay.update({
      points: [{ position: [0, 0, Number.NEGATIVE_INFINITY] }],
    });
    expect(mesh.isEnabled()).toBe(false);
    overlay.update({
      points: [{ position: [3, 2, 1] }, { position: [0, 1, 2] }],
    });
    expect(mesh.isEnabled()).toBe(true);
    expect(mesh.thinInstanceCount).toBe(2);
    expect(
      mesh.thinInstanceGetWorldMatrices()[1].getTranslation().asArray(),
    ).toEqual([0, 1, 2]);
    overlay.dispose();
  });
});
