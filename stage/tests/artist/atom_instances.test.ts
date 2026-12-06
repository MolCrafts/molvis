import { Block } from "@molcrafts/molvis-core/molrs";
import { afterEach, describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import {
  buildAtomBuffers,
  buildAtomInstances,
} from "../../src/artist/atom_buffer";
import {
  type AtomInstanceInput,
  fillAtomInstances,
} from "../../src/artist/atom_instances";
import { BALL_AND_STICK } from "../../src/artist/representation";
import type { StyleManager } from "../../src/artist/style_manager";
import { setComputeRuntimeForTests } from "../../src/compute/runtime";
import { installScriptedComputeHost } from "../workload_test_helpers";

/** Two species: C (grey, r 0.7, shown) and H (white, r 0.3, hidden). */
function input(overrides: Partial<AtomInstanceInput> = {}): AtomInstanceInput {
  return {
    x: Float64Array.of(0, 1, 2),
    y: Float64Array.of(0, 0, 0),
    z: Float64Array.of(0, 0, 3),
    species: Uint32Array.of(0, 1, 0),
    table: Float64Array.of(0.5, 0.5, 0.5, 1, 0.7, 1, 1, 1, 1, 1, 0.3, 0),
    radiusScale: 1,
    skeletal: false,
    ...overrides,
  };
}

describe("fillAtomInstances", () => {
  it("fills centre and radius, color and style per species", () => {
    const out = fillAtomInstances(input());
    expect(Array.from(out.instanceData)).toEqual(
      Array.from(Float32Array.of(0, 0, 0, 0.7, 1, 0, 0, 0.3, 2, 0, 3, 0.7)),
    );
    expect(Array.from(out.instanceColor.subarray(4, 8))).toEqual([1, 1, 1, 1]);
    // Style: shown flag per species, reveal 0, skeletal flag.
    expect(Array.from(out.instanceStyle)).toEqual([
      1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0,
    ]);
    expect(out.instanceMap).toBeUndefined();
  });

  it("applies per-atom radii, visibility and color overrides", () => {
    const out = fillAtomInstances(
      input({
        radiusScale: 2,
        radii: Float64Array.of(Number.NaN, 0.5, Number.NaN),
        visible: Uint8Array.of(1, 0, 1),
        overrides: {
          r: Float64Array.of(Number.NaN, 0.1, 0.9),
          g: Float64Array.of(Number.NaN, 0.2, 0.8),
          b: Float64Array.of(Number.NaN, 0.3, 0.7),
        },
        skeletal: true,
      }),
    );
    expect([3, 7, 11].map((i) => out.instanceData[i])).toEqual(
      Array.from(Float32Array.of(1.4, 1, 1.4)),
    );
    // A hidden atom keeps its color at 0.2 alpha; NaN overrides fall back.
    expect(Array.from(out.instanceColor)).toEqual(
      Array.from(
        Float32Array.of(0.5, 0.5, 0.5, 1, 0.1, 0.2, 0.3, 0.2, 0.9, 0.8, 0.7, 1),
      ),
    );
    expect(out.instanceStyle[2]).toBe(1);
  });

  it("drops unplaced atoms and maps slots back to rows", () => {
    const out = fillAtomInstances(input({ unplaced: Uint8Array.of(1, 0, 0) }));
    expect(out.instanceData.length).toBe(8);
    expect(Array.from(out.instanceMap ?? [])).toEqual([1, 2]);
    expect(out.instanceData[0]).toBe(1);
  });
});

function styles(): StyleManager {
  return {
    getAtomStyle: (element: string) =>
      element === "H"
        ? { color: "#ffffff", radius: 0.3, alpha: 1 }
        : { color: "#808080", radius: 0.7, alpha: 1 },
    getTypeStyle: () => ({ color: "#111111", radius: 0.4, alpha: 1 }),
    getRepresentation: () => BALL_AND_STICK,
    getCategoricalStrategy: () => undefined,
  } as unknown as StyleManager;
}

function water(n: number): Block {
  const atoms = new Block();
  atoms.set(
    "x",
    Float64Array.from({ length: n }, (_, i) => i),
  );
  atoms.set("y", new Float64Array(n));
  atoms.set("z", new Float64Array(n));
  atoms.set(
    "element",
    Array.from({ length: n }, (_, i) => (i % 3 === 0 ? "O" : "H")),
  );
  return atoms;
}

describe("fillAtomInstances spatial order", () => {
  /** Rows alternate between two clusters 1000 Å apart along each axis. */
  function twoClusters(count: number): AtomInstanceInput {
    const x = new Float64Array(count);
    const y = new Float64Array(count);
    const z = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      const far = (i % 2) * 1000;
      x[i] = far + (i % 7);
      y[i] = far + (i % 5);
      z[i] = far + (i % 3);
    }
    return input({ x, y, z, species: new Uint32Array(count) });
  }

  it("draws nearby atoms in neighbouring slots", () => {
    const out = fillAtomInstances({ ...twoClusters(64), spatialOrder: true });
    const map = out.instanceMap ?? new Uint32Array();
    // Every row once.
    expect([...map].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 64 }, (_, i) => i),
    );
    // Slot s holds row map[s].
    for (let slot = 0; slot < 64; slot++) {
      expect(out.instanceData[slot * 4]).toBe(
        (map[slot] % 2) * 1000 + (map[slot] % 7),
      );
    }
    // One cluster fills the first half, the other the second.
    const firstHalf = new Set([...map.subarray(0, 32)].map((row) => row % 2));
    expect(firstHalf.size).toBe(1);
  });

  it("keeps each run of slots compact on a lattice in row order", () => {
    const side = 32;
    const count = side ** 3;
    const x = new Float64Array(count);
    const y = new Float64Array(count);
    const z = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      x[i] = i % side;
      y[i] = Math.floor(i / side) % side;
      z[i] = Math.floor(i / side ** 2);
    }
    const out = fillAtomInstances({
      ...input({ x, y, z, species: new Uint32Array(count) }),
      spatialOrder: true,
    });
    // An eighth of the slots spans an eighth of the box, not a slab of it.
    const run = count / 8;
    for (let start = 0; start < count; start += run) {
      const extent = [0, 1, 2].map((a) => {
        let lo = Infinity;
        let hi = -Infinity;
        for (let slot = start; slot < start + run; slot++) {
          const v = out.instanceData[slot * 4 + a];
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
        }
        return hi - lo;
      });
      expect(extent).toEqual([side / 2 - 1, side / 2 - 1, side / 2 - 1]);
    }
  });

  it("keeps dropping unplaced atoms", () => {
    const unplaced = new Uint8Array(64);
    unplaced[5] = 1;
    const out = fillAtomInstances({
      ...twoClusters(64),
      unplaced,
      spatialOrder: true,
    });
    expect(out.instanceMap?.length).toBe(63);
    expect([...(out.instanceMap ?? [])]).not.toContain(5);
  });
});

describe("buildAtomInstances", () => {
  afterEach(() => setComputeRuntimeForTests(null));

  it("builds a large frame on the compute worker, matching the in-thread build", async () => {
    const kinds: string[] = [];
    installScriptedComputeHost(({ id, job, emit }) => {
      kinds.push(job.kind);
      if (job.kind !== "atom-instances") {
        emit({ type: "error", id, message: `no ${job.kind}` });
        return;
      }
      emit({
        type: "done",
        id,
        result: {
          kind: "atom-instances",
          result: fillAtomInstances(job.payload),
        },
      });
    });
    const block = water(30);
    const built = await buildAtomInstances(block, styles(), {}, 10);
    expect(kinds).toEqual(["atom-instances"]);

    const local = buildAtomBuffers(block, styles());
    for (const name of ["instanceData", "instanceColor", "instanceStyle"]) {
      expect(Array.from(built.buffers.get(name) ?? [])).toEqual(
        Array.from(local.buffers.get(name) ?? []),
      );
    }
  });

  it("builds a small frame in-thread", async () => {
    const kinds: string[] = [];
    installScriptedComputeHost(({ job }) => {
      kinds.push(job.kind);
    });
    const built = await buildAtomInstances(water(6), styles(), {}, 10);
    expect(kinds).toEqual([]);
    expect(built.buffers.get("instanceData")?.length).toBe(24);
  });
});
