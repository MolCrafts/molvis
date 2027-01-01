import { type Mesh, NullEngine, Scene, VertexBuffer } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, it } from "@rstest/core";
import { VectorFieldOverlay } from "../../src/overlays/vector_field";

// Vertical arrows leave the row index in the x translation of both instances.
function field(count: number) {
  const positions = new Float32Array(count * 3);
  const vectors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = i;
    vectors[i * 3 + 1] = 1;
  }
  return { positions, vectors };
}

function rows(mesh: Mesh) {
  return mesh.thinInstanceGetWorldMatrices().map((m) => m.getTranslation().x);
}

function colors(mesh: Mesh) {
  const data = mesh.getVertexBuffer(VertexBuffer.ColorInstanceKind)?.getData();
  if (!(data instanceof Float32Array))
    throw new Error("Missing instance colors");
  return Array.from(data);
}

describe("VectorFieldOverlay", () => {
  let scene: Scene;
  beforeEach(() => {
    scene = new Scene(new NullEngine());
  });
  afterEach(() => {
    scene.getEngine().dispose();
  });

  it("spreads a stable sample across the field and uses an unsampled maximum", () => {
    const data = field(10_000);
    data.vectors[3 * 9998 + 1] = 2;
    const overlay = VectorFieldOverlay.create(scene, {
      ...data,
      maxArrows: 100,
    });
    const sample = rows(scene.meshes[0] as Mesh);
    expect(sample).toHaveLength(100);
    expect(sample[0]).toBe(0);
    expect(sample[99]).toBe(9999);
    for (let i = 1; i < sample.length; i++) {
      expect(sample[i] - sample[i - 1]).toBe(101);
    }
    expect(overlay.totalCount).toBe(10_000);
    expect(overlay.drawnCount).toBe(100);
    overlay.update({ shaftRadius: 0.1 });
    expect(scene.meshes).toHaveLength(2);
    for (const mesh of scene.meshes as Mesh[]) {
      expect(rows(mesh)).toEqual(sample);
      expect(colors(mesh).slice(0, 4)).toEqual([0, 1, 0, 1]);
    }
  });

  it.each([2, 3])(
    "preserves whole-field colors for piconewton forces with limit %i",
    (maxArrows) => {
      const data = field(3);
      data.vectors[4] = 2;
      const overlay = VectorFieldOverlay.create(scene, { ...data, maxArrows });
      const reference = colors(scene.meshes[0] as Mesh);
      // The peak is omitted at limit 2. Express the same forces in newtons.
      overlay.update({
        vectors: data.vectors.map((v) => v * 1e-12),
        scale: 1e12,
      });
      for (const mesh of scene.meshes as Mesh[]) {
        expect(colors(mesh)).toEqual(reference);
      }
    },
  );

  it("draws small nonzero vectors at their own origins below the limit", () => {
    const data = field(3);
    data.vectors[4] = 1e-12;
    const overlay = VectorFieldOverlay.create(scene, { ...data, maxArrows: 4 });
    expect(overlay.drawnCount).toBe(3);
    for (const mesh of scene.meshes as Mesh[]) {
      expect(rows(mesh)).toEqual([0, 1, 2]);
      expect(colors(mesh)[7]).toBe(1);
    }
  });

  it("keeps every row up to the limit, allows zero, and rebuilds with one arrow", () => {
    const overlay = VectorFieldOverlay.create(scene, {
      ...field(3),
      maxArrows: 3,
    });
    expect(rows(scene.meshes[0] as Mesh)).toEqual([0, 1, 2]);
    overlay.update({ maxArrows: 4 });
    expect(rows(scene.meshes[0] as Mesh)).toEqual([0, 1, 2]);
    overlay.update({ maxArrows: 0 });
    expect(overlay.drawnCount).toBe(0);
    expect(overlay.totalCount).toBe(3);
    expect(scene.meshes).toHaveLength(0);
    overlay.update({ maxArrows: 1 });
    expect(rows(scene.meshes[0] as Mesh)).toEqual([1]);
  });

  it("skips invalid rows before sampling and keeps both buffers finite", () => {
    const data = field(6);
    data.vectors[0] = Number.NaN;
    data.vectors[8] = Number.POSITIVE_INFINITY;
    data.positions[13] = Number.NEGATIVE_INFINITY;
    data.vectors[13] = 100;
    const overlay = VectorFieldOverlay.create(scene, { ...data, maxArrows: 2 });
    expect(overlay.totalCount).toBe(6);
    expect(overlay.drawnCount).toBe(2);
    expect(rows(scene.meshes[0] as Mesh)).toEqual([1, 5]);
    overlay.update({ maxArrows: 6 });
    expect(overlay.drawnCount).toBe(3);
    for (const mesh of scene.meshes as Mesh[]) {
      expect(rows(mesh)).toEqual([1, 3, 5]);
      for (const matrix of mesh.thinInstanceGetWorldMatrices()) {
        expect(matrix.asArray().every(Number.isFinite)).toBe(true);
      }
      expect(colors(mesh)).toEqual([1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1]);
    }
    overlay.update({
      vectors: new Float32Array(data.vectors.length).fill(Number.NaN),
    });
    expect(overlay.drawnCount).toBe(0);
    expect(scene.meshes).toHaveLength(0);
  });

  it("rejects invalid limits without replacing the working overlay", () => {
    const data = field(2);
    const overlay = VectorFieldOverlay.create(scene, data);
    for (const maxArrows of [-1, 1.5, Number.NaN, Infinity]) {
      expect(() =>
        VectorFieldOverlay.create(scene, { ...data, maxArrows }),
      ).toThrow(/maxArrows/);
      expect(() => overlay.update({ maxArrows })).toThrow(/maxArrows/);
    }
    expect(overlay.props.maxArrows).toBe(5000);
    expect(rows(scene.meshes[0] as Mesh)).toEqual([0, 1]);
  });
});
