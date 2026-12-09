import { toDomainUint } from "@molcrafts/molvis-core";
import { Block } from "@molcrafts/molvis-core/molrs";
import { afterEach, describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import {
  buildBondBuffers,
  buildBondInstances,
} from "../../src/artist/bond_buffer";
import { fillBondInstances } from "../../src/artist/bond_instances";
import { setComputeRuntimeForTests } from "../../src/compute/runtime";
import { installScriptedComputeHost } from "../workload_test_helpers";

const NAMES = [
  "instanceData0",
  "instanceData1",
  "instanceColor0",
  "instanceColor1",
  "instanceSplit",
];

/** A zig-zag chain of `n` atoms; every third bond is double. */
function chain(n: number): { atoms: Block; bonds: Block } {
  const atoms = new Block();
  atoms.set(
    "x",
    Float64Array.from({ length: n }, (_, i) => i * 1.4),
  );
  atoms.set(
    "y",
    Float64Array.from({ length: n }, (_, i) => (i % 2) * 0.8),
  );
  atoms.set("z", new Float64Array(n));
  atoms.set("element", Array(n).fill("C"));
  const bonds = new Block();
  const m = n - 1;
  bonds.set("atomi", toDomainUint(Array.from({ length: m }, (_, b) => b)));
  bonds.set("atomj", toDomainUint(Array.from({ length: m }, (_, b) => b + 1)));
  const order = Array.from({ length: m }, (_, b) => (b % 3 === 0 ? 2 : 1));
  bonds.set("bond_type", toDomainUint(order));
  bonds.set("bond_number", toDomainUint(order));
  return { atoms, bonds };
}

function colors(n: number): Float32Array {
  return Float32Array.from({ length: n * 4 }, (_, k) =>
    k % 4 === 3 ? 1 : k / (n * 4),
  );
}

describe("buildBondInstances", () => {
  afterEach(() => setComputeRuntimeForTests(null));

  it("builds a large bond set on the compute worker, matching the in-thread build", async () => {
    const kinds: string[] = [];
    installScriptedComputeHost(({ id, job, emit }) => {
      kinds.push(job.kind);
      if (job.kind !== "bond-instances") {
        emit({ type: "error", id, message: `no ${job.kind}` });
        return;
      }
      emit({
        type: "done",
        id,
        result: {
          kind: "bond-instances",
          result: fillBondInstances(job.payload),
        },
      });
    });
    const { atoms, bonds } = chain(40);
    const options = {
      radius: 0.12,
      visible: (i: number) => i !== 5,
      visibleBond: (_b: number, i: number) => i !== 9,
      miDisplacements: Float64Array.from({ length: 39 * 3 }, (_, k) =>
        k % 3 === 0 ? 1.4 : k % 3 === 1 ? 0.8 * (k % 2 ? 1 : -1) : 0,
      ),
    };
    const built = await buildBondInstances(
      bonds,
      atoms,
      colors(40),
      options,
      10,
    );
    expect(kinds).toEqual(["bond-instances"]);

    const local = buildBondBuffers(bonds, atoms, colors(40), options);
    expect(built?.instanceCount).toBe(local?.instanceCount);
    expect(Array.from(built?.instanceMap ?? [])).toEqual(
      Array.from(local?.instanceMap ?? []),
    );
    for (const name of NAMES) {
      expect(Array.from(built?.buffers.get(name) ?? [])).toEqual(
        Array.from(local?.buffers.get(name) ?? []),
      );
    }
  });

  it("builds a small bond set in-thread", async () => {
    const kinds: string[] = [];
    installScriptedComputeHost(({ job }) => {
      kinds.push(job.kind);
    });
    const { atoms, bonds } = chain(6);
    const built = await buildBondInstances(bonds, atoms, colors(6), {}, 10);
    expect(kinds).toEqual([]);
    // 5 bonds, two of them double: 7 sticks.
    expect(built?.instanceCount).toBe(7);
  });
});
