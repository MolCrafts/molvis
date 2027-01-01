import type { Mesh } from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import { ATOM_IMPOSTOR_SPEC } from "../src/artist/material_spec";
import { ImpostorState } from "../src/scene_index";

// ImpostorState's index bookkeeping (getIndex / getIdByIndex / promote /
// renderIndicesForLogicalId) only reads mesh.uniqueId, so a stub mesh works.
// These tests lock the behavior across the identity (no frameInstanceMap) and
// multi-order (frameInstanceMap present) paths — the C7 identity-skip must
// preserve every assertion here.
function makeState(): ImpostorState {
  return new ImpostorState(
    { uniqueId: 7 } as Mesh,
    ATOM_IMPOSTOR_SPEC.bufferDefs,
    64,
  );
}

const NO_BUFFERS = new Map<string, Float32Array>();

describe("ImpostorState index maps", () => {
  describe("identity mapping (no frameInstanceMap)", () => {
    it("getIndex / getIdByIndex are identity over the frame segment", () => {
      const s = makeState();
      s.setFrameData(NO_BUFFERS, 3);
      for (let i = 0; i < 3; i++) {
        expect(s.getIndex(i)).toBe(i);
        expect(s.getIdByIndex(i)).toBe(i);
        expect(s.renderIndicesForLogicalId(i)).toEqual([i]);
      }
    });

    it("append places an edit after the frame segment", () => {
      const s = makeState();
      s.setFrameData(NO_BUFFERS, 3);
      const abs = s.append(100, NO_BUFFERS, 1);
      expect(abs).toBe(3);
      expect(s.getIndex(100)).toBe(3);
      expect(s.getIdByIndex(3)).toBe(100);
      expect(s.renderIndicesForLogicalId(100)).toEqual([3]);
    });

    it("promote moves the frame segment into edit space, preserving ids", () => {
      const s = makeState();
      s.setFrameData(NO_BUFFERS, 3);
      s.promoteFrameSegmentToEdits();
      expect(s.frameOffset).toBe(0);
      // Every former frame id is still resolvable at the same absolute slot.
      for (let i = 0; i < 3; i++) {
        expect(s.getIdByIndex(i)).toBe(i);
        expect(s.getIndex(i)).toBe(i);
      }
    });
  });

  describe("multi-order mapping (frameInstanceMap present)", () => {
    it("restores the shifted tail after a failed multi-slot removal upload", () => {
      const s = makeState();
      s.setFrameData(NO_BUFFERS, 1);
      const first = Float32Array.from({ length: 8 }, (_, i) => i + 1);
      const last = Float32Array.from({ length: 12 }, (_, i) => i + 9);
      s.append(7, new Map([["instanceData", first]]), 2);
      s.append(8, new Map([["instanceData", last]]), 3);
      const uploads: number[][] = [];
      const upload = () => {
        const data = s.buffers.get("instanceData")!.data;
        uploads.push([...data.subarray(4, 4 * s.getTotalCount())]);
        if (uploads.length === 1) throw new Error("upload failed");
      };

      expect(() => s.remove(7, upload)).toThrow("upload failed");
      expect(uploads).toEqual([[...last], [...first, ...last]]);
      expect(s.renderIndicesForLogicalId(7)).toEqual([1, 2]);
      expect(s.renderIndicesForLogicalId(8)).toEqual([3, 4, 5]);

      s.remove(7, upload);
      expect(s.renderIndicesForLogicalId(8)).toEqual([1, 2, 3]);
      expect(s.readAll(8, "instanceData")).toEqual(last);
    });

    it("tracks all render indices per logical id", () => {
      const s = makeState();
      // 4 render instances, logical ids [0,0,1,1] — two double-bonds.
      s.setFrameData(NO_BUFFERS, 4, new Uint32Array([0, 0, 1, 1]));
      expect(s.getIndex(0)).toBe(0);
      expect(s.getIndex(1)).toBe(2);
      expect(s.renderIndicesForLogicalId(0)).toEqual([0, 1]);
      expect(s.renderIndicesForLogicalId(1)).toEqual([2, 3]);
      // Picking carries render indices; the owner resolves their logical IDs.
      expect(s.getIdByIndex(1)).toBe(0);
      expect(s.getIdByIndex(2)).toBe(1);
      expect(s.getIndex(2)).toBeUndefined();
    });

    it("promote maps every render instance back to its logical id", () => {
      const s = makeState();
      s.setFrameData(NO_BUFFERS, 4, new Uint32Array([0, 0, 1, 1]));
      s.promoteFrameSegmentToEdits();
      expect(s.frameOffset).toBe(0);
      expect(s.getIdByIndex(0)).toBe(0);
      expect(s.getIdByIndex(1)).toBe(0);
      expect(s.getIdByIndex(2)).toBe(1);
      expect(s.getIdByIndex(3)).toBe(1);
    });
  });

  describe("allLogicalIds (select-all universe)", () => {
    it("yields frame ids then edit ids on the identity path", () => {
      const s = makeState();
      s.setFrameData(NO_BUFFERS, 3);
      s.append(100, NO_BUFFERS, 1);
      expect([...s.allLogicalIds()]).toEqual([0, 1, 2, 100]);
    });

    it("yields each multi-order logical id exactly once", () => {
      const s = makeState();
      // 4 render instances but only 2 logical bonds.
      s.setFrameData(NO_BUFFERS, 4, new Uint32Array([0, 0, 1, 1]));
      expect([...s.allLogicalIds()]).toEqual([0, 1]);
    });

    it("is empty for an empty scene", () => {
      const s = makeState();
      s.setFrameData(NO_BUFFERS, 0);
      expect([...s.allLogicalIds()]).toEqual([]);
    });
  });
});

describe("ImpostorState compressed frame mapping", () => {
  it("resolves frame and edit slots without collisions or phantom IDs", () => {
    const s = makeState();
    s.setFrameData(
      new Map([
        ["instanceData", Float32Array.from({ length: 8 }, (_, i) => i)],
      ]),
      2,
      Uint32Array.of(1, 2),
    );
    s.append(9, NO_BUFFERS);
    expect(s.getIndex(0)).toBeUndefined();
    expect(s.getIndex(2)).toBe(1);
    expect(s.getIdByIndex(0)).toBe(1);
    expect(s.getIdByIndex(1)).toBe(2);
    expect(s.getIdByIndex(2)).toBe(9);
    expect(s.read(2, "instanceData")?.[0]).toBe(4);
    expect(s.readAll(2, "instanceData")?.[0]).toBe(4);
    expect(s.getIdByIndex(-1)).toBeUndefined();
    s.updateMulti(2, new Map([["instanceData", Float32Array.of(123)]]));
    expect(s.read(2, "instanceData")?.[0]).toBe(123);
  });

  it("keeps every existing multi-slot edit mapped when promoting a frame", () => {
    const s = makeState();
    s.setFrameData(NO_BUFFERS, 2, Uint32Array.of(1, 2));
    s.append(9, NO_BUFFERS, 2);
    s.promoteFrameSegmentToEdits();
    expect(s.getIdByIndex(2)).toBe(9);
    expect(s.getIdByIndex(3)).toBe(9);
    s.remove(1);
    expect(s.getIndex(1)).toBeUndefined();
    expect(s.getIndex(2)).toBe(0);
    expect(s.getIndex(9)).toBe(1);
  });

  describe("one-to-one mapping (a spatial or compacted atom order)", () => {
    const order = new Uint32Array([2, 0, 3]); // row 1 dropped

    it("resolves both ways without per-atom maps", () => {
      const s = makeState();
      s.setFrameData(NO_BUFFERS, 3, order);
      expect([0, 1, 2].map((slot) => s.getIdByIndex(slot))).toEqual([2, 0, 3]);
      expect([0, 1, 2, 3].map((row) => s.getIndex(row))).toEqual([
        1,
        undefined,
        0,
        2,
      ]);
      expect(s.renderIndicesForLogicalId(3)).toEqual([2]);
      expect(s.renderIndicesForLogicalId(1)).toEqual([]);
      // A 10^7-atom frame must not cost 10^7 Map entries.
      expect(s.frameIdToIndex.size).toBe(0);
      expect(s.logicalToAllIndices.size).toBe(0);
    });

    it("lists its slots and promotes them into edit space", () => {
      const s = makeState();
      s.setFrameData(NO_BUFFERS, 3, order);
      expect([...s.frameLogicalIds()].sort((a, b) => a[0] - b[0])).toEqual([
        [0, 1],
        [2, 0],
        [3, 2],
      ]);
      s.promoteFrameSegmentToEdits();
      expect(s.getIndex(3)).toBe(2);
      expect(s.getIdByIndex(0)).toBe(2);
      expect(s.getIndex(1)).toBeUndefined();
    });
  });
});
