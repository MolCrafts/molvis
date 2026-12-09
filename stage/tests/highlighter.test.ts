import type { Scene } from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import { Highlighter } from "../src/highlighter";
import type { MolecularObject } from "../src/scene/molecular_object";
import type { SelectionState } from "../src/selection_manager";

// Structural fakes only: no Babylon scene, no SceneIndex, no MolvisApp. The
// Highlighter reads Babylon's CPU-side thin-instance storage and uploads the
// instances it changed, so a mesh is a uniqueId + that storage + upload logs.

/** One GPU sub-range upload: `floats` floats at float `offset`. */
interface PartialUpload {
  name: string;
  offset: number;
  floats: number;
}

class FakeMesh {
  /** Whole-buffer uploads (`thinInstanceSetBuffer`). */
  readonly uploads: string[] = [];
  readonly partial: PartialUpload[] = [];
  readonly instanceColor: Float32Array;
  readonly instanceStyle: Float32Array;
  readonly _userThinInstanceBuffersStorage: {
    data: Record<string, Float32Array>;
    vertexBuffers: Record<string, unknown>;
  };

  constructor(
    readonly uniqueId: number,
    count: number,
    onGpu = true,
  ) {
    this.instanceColor = new Float32Array(count * 4).fill(0.25);
    this.instanceStyle = new Float32Array(count * 4);
    this._userThinInstanceBuffersStorage = {
      data: {
        instanceColor: this.instanceColor,
        instanceStyle: this.instanceStyle,
      },
      vertexBuffers: onGpu ? { instanceColor: {}, instanceStyle: {} } : {},
    };
  }

  thinInstanceSetBuffer(name: string): void {
    this.uploads.push(name);
  }

  thinInstancePartialBufferUpdate(
    name: string,
    data: Float32Array,
    offset: number,
  ): void {
    this.partial.push({ name, offset, floats: data.length });
  }

  count(name: string): number {
    return this.uploads.filter((n) => n === name).length;
  }

  ranges(name: string): Array<[number, number]> {
    return this.partial
      .filter((u) => u.name === name)
      .map((u) => [u.offset, u.floats]);
  }
}

function selection(atoms: number[]): SelectionState {
  return {
    atoms: new Set(atoms),
    bonds: new Set(),
    revision: 1,
    highlightColor: null,
  };
}

function makeHighlighter(mesh: FakeMesh): Highlighter {
  const scene = {
    getMeshByUniqueId: (id: number) => (id === mesh.uniqueId ? mesh : null),
  } as unknown as Scene;
  const object = {
    services: {
      world: { scene },
      styleManager: { getTheme: () => ({ selectionColor: "#ff0000" }) },
    },
    sceneIndex: {
      getSelectionKeyForAtom: (atomId: number) => `${mesh.uniqueId}:${atomId}`,
      getSelectionKeysForBond: () => [],
      getMeta: () => undefined,
    },
    selection: { getState: () => selection([]) },
  } as unknown as MolecularObject;
  return new Highlighter(object);
}

describe("Highlighter", () => {
  it("uploads only the changed instances, one range per run", () => {
    const mesh = new FakeMesh(7, 1000);
    const highlighter = makeHighlighter(mesh);

    highlighter.highlightSelection(selection([0, 1, 2]));

    // Atoms 0..2 are one run: 12 floats from float 0, never the whole buffer.
    expect(mesh.count("instanceColor")).toBe(0);
    expect(mesh.count("instanceStyle")).toBe(0);
    expect(mesh.ranges("instanceColor")).toEqual([[0, 12]]);
    expect(mesh.ranges("instanceStyle")).toEqual([[0, 12]]);
    // Reveal flag set for every highlighted atom, left alone for the rest.
    expect([1, 5, 9, 13].map((i) => mesh.instanceStyle[i])).toEqual([
      1, 1, 1, 0,
    ]);
    // RGB overwritten (linear red), alpha preserved.
    expect(mesh.instanceColor[0]).toBeCloseTo(1, 5);
    expect(mesh.instanceColor[1]).toBeCloseTo(0, 5);
    expect(mesh.instanceColor[3]).toBeCloseTo(0.25, 5);
  });

  it("restores and re-hides only the highlighted instances on clearAll", () => {
    const mesh = new FakeMesh(3, 500);
    const highlighter = makeHighlighter(mesh);
    highlighter.highlightSelection(selection([0, 1, 2]));

    highlighter.clearAll();

    expect(mesh.count("instanceColor")).toBe(0);
    expect(mesh.ranges("instanceColor")).toEqual([
      [0, 12],
      [0, 12],
    ]);
    expect(mesh.ranges("instanceStyle")).toEqual([
      [0, 12],
      [0, 12],
    ]);
    expect([1, 5, 9].map((i) => mesh.instanceStyle[i])).toEqual([0, 0, 0]);
    expect(mesh.instanceColor[0]).toBeCloseTo(0.25, 5);
  });

  it("does not upload when a pass changes nothing", () => {
    const mesh = new FakeMesh(1, 2);
    const highlighter = makeHighlighter(mesh);
    highlighter.highlightSelection(selection([1]));
    const before = mesh.uploads.length;

    highlighter.highlightSelection(selection([1]));

    expect(mesh.uploads.length).toBe(before);
  });

  it("uploads a changed atom far from the start as its own small range", () => {
    const mesh = new FakeMesh(2, 100_000);
    const highlighter = makeHighlighter(mesh);
    highlighter.highlightSelection(selection([40_000, 70_000]));

    expect(mesh.ranges("instanceColor")).toEqual([
      [160_000, 4],
      [280_000, 4],
    ]);
  });

  it("uploads one spanning range when the changes are too scattered", () => {
    const mesh = new FakeMesh(4, 10_000);
    const highlighter = makeHighlighter(mesh);
    const scattered = Array.from({ length: 200 }, (_, i) => 100 + i * 10);
    highlighter.highlightSelection(selection(scattered));

    // 200 runs would be 200 GPU calls; one span from first to last is cheaper.
    expect(mesh.ranges("instanceColor")).toEqual([[400, (2090 + 1) * 4 - 400]]);
  });

  it("uploads the whole buffer while the GPU has none yet", () => {
    const mesh = new FakeMesh(5, 10, false);
    const highlighter = makeHighlighter(mesh);
    highlighter.highlightSelection(selection([3]));

    expect(mesh.count("instanceColor")).toBe(1);
    expect(mesh.count("instanceStyle")).toBe(1);
    expect(mesh.partial).toEqual([]);
  });
});
