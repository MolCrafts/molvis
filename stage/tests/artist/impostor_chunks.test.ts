import {
  type Material,
  MeshBuilder,
  NullEngine,
  Scene,
  StandardMaterial,
  Vector3,
} from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import {
  CHUNK_INSTANCES,
  chunkBounds,
  ImpostorChunks,
} from "../../src/artist/impostor_chunks";

describe("chunkBounds", () => {
  it("wraps atom spheres", () => {
    const data = Float32Array.of(0, 0, 0, 1, 4, -2, 1, 0.5);
    const bounds = chunkBounds("atom", new Map([["instanceData", data]]), 0, 2);
    expect(bounds.min).toEqual([-1, -2.5, -1]);
    expect(bounds.max).toEqual([4.5, 1, 1.5]);
  });

  it("wraps bond sticks, half a length and a radius around each centre", () => {
    const centre = Float32Array.of(9, 9, 9, 9, 0, 0, 0, 0.1);
    const axis = Float32Array.of(1, 0, 0, 9, 1, 0, 0, 2);
    const bounds = chunkBounds(
      "bond",
      new Map([
        ["instanceData0", centre],
        ["instanceData1", axis],
      ]),
      1,
      1,
    );
    expect(bounds.min.map((v) => +v.toFixed(5))).toEqual([-1.1, -1.1, -1.1]);
    expect(bounds.max.map((v) => +v.toFixed(5))).toEqual([1.1, 1.1, 1.1]);
  });
});

function layer(count: number) {
  const scene = new Scene(new NullEngine());
  const mesh = MeshBuilder.CreatePlane("atoms", { size: 1 }, scene);
  mesh.material = new StandardMaterial("near", scene);
  const data = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    data[i * 4] = i;
    data[i * 4 + 3] = 0.5;
  }
  const buffers = new Map([["instanceData", { data, stride: 4 }]]);
  mesh.thinInstanceSetBuffer("instanceData", data, 4, false);
  mesh.forcedInstanceCount = count;
  const far: Material = new StandardMaterial("far", scene);
  const chunks = new ImpostorChunks(mesh, "atom", () => far);
  return { scene, mesh, buffers, chunks, far };
}

describe("ImpostorChunks", () => {
  it("draws a small layer as one mesh", () => {
    const { mesh, buffers, chunks } = layer(100);
    chunks.sync(buffers, 100);
    expect(chunks.parts()).toEqual([]);
    expect(mesh.layerMask).not.toBe(0);
  });

  it("splits a large layer into culled chunks over the shared buffers", () => {
    const count = CHUNK_INSTANCES * 2 + 5;
    const { mesh, buffers, chunks } = layer(count);
    chunks.sync(buffers, count);

    const parts = chunks.parts();
    expect(parts.map((p) => [p.offset, p.mesh.forcedInstanceCount])).toEqual([
      [0, CHUNK_INSTANCES],
      [CHUNK_INSTANCES, CHUNK_INSTANCES],
      [CHUNK_INSTANCES * 2, 5],
    ]);
    // The layer keeps the buffers but no longer draws; the chunks do,
    // each culled by its own bounds.
    expect(mesh.layerMask).toBe(0);
    for (const { mesh: part } of parts) {
      expect(part.alwaysSelectAsActiveMesh).toBe(false);
      expect(part.parent).toBe(mesh);
      expect(part.getVertexBuffer("instanceData")?.getWrapperBuffer()).toBe(
        mesh.getVertexBuffer("instanceData")?.getWrapperBuffer(),
      );
    }
    const last = parts[2].mesh.getBoundingInfo().boundingBox;
    expect(last.minimum.x).toBeCloseTo(CHUNK_INSTANCES * 2 - 0.5);
    expect(last.maximum.x).toBeCloseTo(count - 1 + 0.5);
  });

  it("moves chunk bounds with the atoms and rebuilds on a new buffer", () => {
    const count = CHUNK_INSTANCES + 1;
    const { mesh, buffers, chunks } = layer(count);
    chunks.sync(buffers, count);
    const first = chunks.parts()[1].mesh;

    const data = buffers.get("instanceData")?.data ?? new Float32Array();
    data[CHUNK_INSTANCES * 4] = 1000;
    chunks.sync(buffers, count);
    expect(chunks.parts()[1].mesh).toBe(first);
    expect(first.getBoundingInfo().boundingBox.maximum.x).toBeCloseTo(1000.5);

    const grown = new Float32Array(data.length + 400);
    grown.set(data);
    mesh.thinInstanceSetBuffer("instanceData", grown, 4, false);
    chunks.sync(new Map([["instanceData", { data: grown, stride: 4 }]]), count);
    expect(chunks.parts()[1].mesh).not.toBe(first);
    expect(first.isDisposed()).toBe(true);
  });

  it("goes back to one mesh when the layer shrinks", () => {
    const count = CHUNK_INSTANCES + 1;
    const { mesh, buffers, chunks } = layer(count);
    chunks.sync(buffers, count);
    const part = chunks.parts()[0].mesh;
    chunks.sync(buffers, 10);
    expect(chunks.parts()).toEqual([]);
    expect(part.isDisposed()).toBe(true);
    expect(mesh.layerMask).not.toBe(0);
  });

  it("is found from its layer and goes with it", () => {
    const count = CHUNK_INSTANCES + 1;
    const { mesh, buffers, chunks } = layer(count);
    chunks.sync(buffers, count);
    expect(ImpostorChunks.of(mesh)).toBe(chunks);
    const part = chunks.parts()[0].mesh;
    mesh.dispose();
    expect(part.isDisposed()).toBe(true);
    expect(ImpostorChunks.of(mesh)).toBeUndefined();
  });

  it("draws chunks whose atoms shrink below the LOD size with the far material", () => {
    const count = CHUNK_INSTANCES + 1;
    const { mesh, buffers, chunks, far } = layer(count);
    chunks.sync(buffers, count);
    const [near, distant] = chunks.parts().map((p) => p.mesh);
    // 0.5 Å atoms: ~10 px a few Å away, under a pixel thousands away.
    chunks.selectLod((center, radius) =>
      center.x < CHUNK_INSTANCES ? 10 * radius : 0.1 * radius,
    );
    expect(near.material).toBe(mesh.material);
    expect(distant.material).toBe(far);
  });

  it("draws nearer chunks first, still between the layer and later layers", () => {
    const count = CHUNK_INSTANCES * 3;
    const { mesh, buffers, chunks } = layer(count);
    mesh.alphaIndex = 1;
    chunks.sync(buffers, count);
    // Atoms run along +x, so the last chunk is nearest an eye far out on +x.
    chunks.orderFrontToBack(new Vector3(1e6, 0, 0));
    const order = chunks.parts().map((p) => p.mesh.alphaIndex);
    expect(order[2]).toBeLessThan(order[1]);
    expect(order[1]).toBeLessThan(order[0]);
    for (const index of order) {
      expect(index).toBeGreaterThanOrEqual(1);
      expect(index).toBeLessThan(2);
    }
  });
});
