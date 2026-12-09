import type { Mesh } from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import { ImpostorState } from "../src/scene_index";

// The dirty-tracking API does not touch the mesh, so a bare stub suffices.
function makeState(): ImpostorState {
  return new ImpostorState({} as Mesh, [
    { name: "instanceSplit", stride: 4 },
    { name: "instanceData", stride: 4 },
    { name: "instanceColor", stride: 4 },
    { name: "instanceStyle", stride: 4 },
  ]);
}

describe("ImpostorState dirty tracking", () => {
  it("starts clean", () => {
    const s = makeState();
    expect(s.needsUpload).toBe(false);
  });

  it("markDirty flags only the named buffers (partial upload)", () => {
    const s = makeState();
    s.markDirty("instanceSplit", "instanceData");
    expect(s.needsUpload).toBe(true);
    expect(s.isAllDirty).toBe(false);
    expect(s.isBufferDirty("instanceSplit")).toBe(true);
    expect(s.isBufferDirty("instanceData")).toBe(true);
    // Unchanged buffers must NOT be re-uploaded — this is the optimization.
    expect(s.isBufferDirty("instanceColor")).toBe(false);
    expect(s.isBufferDirty("instanceStyle")).toBe(false);
  });

  it("markAllDirty flags every buffer", () => {
    const s = makeState();
    s.markAllDirty();
    expect(s.isAllDirty).toBe(true);
    expect(s.isBufferDirty("instanceColor")).toBe(true);
    expect(s.isBufferDirty("instanceStyle")).toBe(true);
  });

  it("a pending full upload wins over a partial mark", () => {
    const s = makeState();
    s.markAllDirty();
    s.markDirty("instanceSplit");
    expect(s.isAllDirty).toBe(true);
    expect(s.isBufferDirty("instanceColor")).toBe(true);
  });

  it("markUploaded clears all dirty state", () => {
    const s = makeState();
    s.markAllDirty();
    s.markDirty("instanceSplit");
    s.markUploaded();
    expect(s.needsUpload).toBe(false);
    expect(s.isAllDirty).toBe(false);
    expect(s.isBufferDirty("instanceSplit")).toBe(false);
  });
});
