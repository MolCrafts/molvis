import type { Mesh } from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import {
  ATOM_IMPOSTOR_SPEC,
  BOND_IMPOSTOR_SPEC,
} from "../src/artist/material_spec";
import { ImpostorState } from "../src/scene_index";

/** Babylon's thin-instance user storage, as `thinInstanceSetBuffer` fills it. */
class FakeMesh {
  readonly created: Array<{ name: string; floats: number }> = [];
  readonly updated: Array<{ name: string; offset: number; floats: number }> =
    [];
  readonly _userThinInstanceBuffersStorage = {
    data: {} as Record<string, Float32Array>,
    vertexBuffers: {} as Record<string, unknown>,
  };

  thinInstanceSetBuffer(name: string, data: Float32Array): void {
    this.created.push({ name, floats: data.length });
    this._userThinInstanceBuffersStorage.data[name] = data;
    this._userThinInstanceBuffersStorage.vertexBuffers[name] = {};
  }

  thinInstancePartialBufferUpdate(
    name: string,
    data: Float32Array,
    offset: number,
  ): void {
    this.updated.push({ name, offset, floats: data.length });
  }
}

function state(mesh: FakeMesh): ImpostorState {
  return new ImpostorState(mesh as unknown as Mesh, [
    { name: "instanceData", stride: 4 },
  ]);
}

const frame = (n: number) =>
  new Map([["instanceData", new Float32Array(n * 4).fill(1)]]);

describe("persistent instance buffers", () => {
  it("creates the GPU buffer once at capacity, then updates it in place", () => {
    const mesh = new FakeMesh();
    const s = state(mesh);
    s.setFrameData(frame(100), 100);

    s.uploadBuffer("instanceData");
    expect(mesh.created).toEqual([
      { name: "instanceData", floats: s.capacity * 4 },
    ]);

    // The next frame rewrites the same array: only the drawn range moves.
    s.uploadBuffer("instanceData");
    s.uploadBuffer("instanceData");
    expect(mesh.created).toHaveLength(1);
    expect(mesh.updated).toEqual([
      { name: "instanceData", offset: 0, floats: 400 },
      { name: "instanceData", offset: 0, floats: 400 },
    ]);
  });

  it("recreates the GPU buffer only when capacity grows", () => {
    const mesh = new FakeMesh();
    const s = state(mesh);
    s.setFrameData(frame(100), 100);
    s.uploadBuffer("instanceData");

    s.setFrameData(frame(90), 90);
    s.uploadBuffer("instanceData");
    expect(mesh.created).toHaveLength(1);

    s.setFrameData(frame(10_000), 10_000);
    s.uploadBuffer("instanceData");
    expect(mesh.created).toHaveLength(2);
    expect(mesh.created[1].floats).toBe(s.capacity * 4);
  });

  it("keeps modest headroom instead of doubling a large frame", () => {
    const s = state(new FakeMesh());
    s.setFrameData(frame(1_000_000), 1_000_000);
    expect(s.capacity).toBeGreaterThanOrEqual(1_000_000);
    expect(s.capacity).toBeLessThanOrEqual(1_125_000);
  });
});

describe("instance layout", () => {
  it("carries no per-instance matrix: the shaders never read one", () => {
    for (const spec of [ATOM_IMPOSTOR_SPEC, BOND_IMPOSTOR_SPEC]) {
      expect(spec.bufferDefs.map((d) => d.name)).not.toContain("matrix");
    }
    // Atoms: centre+radius, color, style — 12 floats an instance.
    expect(
      ATOM_IMPOSTOR_SPEC.bufferDefs.reduce((n, d) => n + d.stride, 0),
    ).toBe(12);
  });
});
