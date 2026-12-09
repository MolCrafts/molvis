import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { Vector3 } from "@babylonjs/core";
import { Frame } from "@molcrafts/molvis-core/molrs";
import type { MolvisApp } from "../../src/app";
import { commands } from "../../src/commands/catalog";
import { CommandManager } from "../../src/commands/manager";
import type { AtomMeta, BondMeta } from "../../src/entity_source";
import { SceneIndex } from "../../src/scene_index";
import { System } from "../../src/system";
import { Trajectory } from "../../src/system/trajectory";
import { RPCRouter } from "../../src/transport/rpc/router";
import { decodeBox } from "../../src/transport/rpc/serialization";

// A real SceneIndex (edit pool, impostor buffers, topology) behind an artist
// that walks the same SceneIndex calls the real Artist makes, minus meshes
// and shaders — so delete, element and bond-order edits and their undo act
// on real scene state.

type Point = [number, number, number];

const ATOM_RADIUS = 0.5;

function atomBuffers([x, y, z]: Point): Map<string, Float32Array> {
  return new Map([["instanceData", Float32Array.of(x, y, z, ATOM_RADIUS)]]);
}

/** A bond's render buffers: one centre/radius per drawn stick, as the Artist builds. */
function bondBuffers(sticks: number): Map<string, Float32Array> {
  return new Map([["instanceData0", new Float32Array(4 * sticks)]]);
}

function sceneApp(atoms: Point[], bonds: Array<[number, number]> = []) {
  const index = new SceneIndex();
  index.meshRegistry.registerAtomLayer({ uniqueId: 1 } as never);
  index.meshRegistry.registerBondLayer({ uniqueId: 2 } as never);
  atoms.forEach(([x, y, z], atomId) => {
    index.createAtom(
      { atomId, element: "C", position: { x, y, z } },
      atomBuffers([x, y, z]),
    );
  });
  bonds.forEach(([atomId1, atomId2], bondId) => {
    const at = (id: number) => {
      const [x, y, z] = atoms[id];
      return { x, y, z };
    };
    index.createBond(
      {
        bondId,
        atomId1,
        atomId2,
        bondType: 1,
        bondNumber: 1,
        start: at(atomId1),
        end: at(atomId2),
      },
      bondBuffers(1),
    );
  });

  const system = new System();
  const app = {
    events: { emit() {} },
    system,
    world: { sceneIndex: index, renderOnce() {} },
    styleManager: {
      getAtomStyle: () => ({ radius: ATOM_RADIUS, color: "#ff0000" }),
    },
    artist: {
      deleteAtom: (meshId: number, id: number) =>
        index.unregisterEditAtom(meshId, id),
      deleteBond: (meshId: number, id: number) =>
        index.unregisterEditBond(meshId, id),
      async drawAtomFromBuffers(
        meta: Omit<AtomMeta, "type">,
        buffers: Map<string, Float32Array>,
      ) {
        index.createAtom(meta, buffers);
      },
      async drawBondFromBuffers(
        meta: Omit<BondMeta, "type">,
        buffers: Map<string, Float32Array>,
      ) {
        const sticks = (buffers.get("instanceData0")?.length ?? 4) / 4;
        index.createBond(meta, buffers, sticks);
      },
      async drawBond(
        start: Vector3,
        end: Vector3,
        options: Omit<BondMeta, "type" | "start" | "end">,
      ) {
        index.createBond(
          {
            ...options,
            start: { x: start.x, y: start.y, z: start.z },
            end: { x: end.x, y: end.y, z: end.z },
          },
          bondBuffers(options.bondNumber),
        );
        return { bondId: options.bondId, meshId: 2 };
      },
      applySceneIndexToMeshes() {},
    },
  } as unknown as MolvisApp;
  (app as { commandManager: CommandManager }).commandManager =
    new CommandManager(app);
  return { app, index, system, router: new RPCRouter(app) };
}

/** Put a cubic periodic cell of `edge` Å on the current frame. */
function setCubicCell(system: System, edge: number): void {
  const frame = new Frame();
  frame.box = decodeBox(
    {
      h: Float64Array.of(edge, 0, 0, 0, edge, 0, 0, 0, edge),
      origin: Float64Array.of(0, 0, 0),
      pbc: [true, true, true],
    },
    [],
  );
  system.trajectory = new Trajectory([frame]);
}

async function call(
  router: RPCRouter,
  method: string,
  params: Record<string, unknown>,
) {
  return (await router.execute({ jsonrpc: "2.0", id: 1, method, params }))
    .content;
}

async function value(
  router: RPCRouter,
  method: string,
  atoms: number[],
): Promise<{ value: number; unit: string }> {
  const content = await call(router, method, { atoms });
  expect(content.error).toBeUndefined();
  return content.result as { value: number; unit: string };
}

describe("measure.* commands", () => {
  // 0 at the origin, 1 along x, 2 along y, 3 lifted along z above 2.
  const POINTS: Point[] = [
    [1.5, 0, 0],
    [0, 0, 0],
    [0, 2, 0],
    [0, 2, 1],
  ];

  it("measures distance in Å", async () => {
    const { router } = sceneApp(POINTS);
    const reply = await value(router, "measure.distance", [1, 2]);
    expect(reply.unit).toBe("Å");
    expect(reply.value).toBeCloseTo(2, 6);
    expect((await value(router, "measure.distance", [0, 2])).value).toBeCloseTo(
      2.5,
      6,
    );
  });

  it("measures the angle at the middle atom in degrees", async () => {
    const { router } = sceneApp(POINTS);
    const reply = await value(router, "measure.angle", [0, 1, 2]);
    expect(reply.unit).toBe("deg");
    expect(reply.value).toBeCloseTo(90, 6);
    expect((await value(router, "measure.angle", [1, 2, 3])).value).toBeCloseTo(
      90,
      6,
    );
  });

  it("measures a dihedral signed as IUPAC does, as Measure mode shows it", async () => {
    const { router } = sceneApp([
      [1, 0, 0],
      [0, 0, 0],
      [0, 0, 1],
      [0, 1, 1],
    ]);
    const reply = await value(router, "measure.dihedral", [0, 1, 2, 3]);
    expect(reply.unit).toBe("deg");
    // Looking from atom 1 to atom 2 (+z), +x turns clockwise onto +y.
    expect(reply.value).toBeCloseTo(90, 6);
    const reversed = await value(router, "measure.dihedral", [3, 2, 1, 0]);
    expect(reversed.value).toBeCloseTo(90, 6);
  });

  it("measures trans and cis dihedrals", async () => {
    const { router } = sceneApp([
      [1, 0, 0],
      [0, 0, 0],
      [0, 0, 1],
      [-1, 0, 1],
      [1, 0, 1],
    ]);
    const trans = await value(router, "measure.dihedral", [0, 1, 2, 3]);
    expect(Math.abs(trans.value)).toBeCloseTo(180, 6);
    const cis = await value(router, "measure.dihedral", [0, 1, 2, 4]);
    expect(cis.value).toBeCloseTo(0, 6);
  });

  it("takes the minimum image across a periodic cell", async () => {
    const { router, system } = sceneApp([
      [0.5, 5, 5],
      [9.5, 5, 5],
      [8.5, 5, 5],
    ]);
    expect((await value(router, "measure.distance", [0, 1])).value).toBeCloseTo(
      9,
      5,
    );
    setCubicCell(system, 10);
    expect((await value(router, "measure.distance", [0, 1])).value).toBeCloseTo(
      1,
      5,
    );
    // Through the boundary 0 sits on the far side of 1 from 2: straight,
    // where the raw vectors would fold it back to 0°.
    expect((await value(router, "measure.angle", [0, 1, 2])).value).toBeCloseTo(
      180,
      4,
    );
  });

  it("refuses the wrong number of atoms, repeats and unknown ids as -32602", async () => {
    const { router } = sceneApp(POINTS);
    for (const [method, atoms] of [
      ["measure.distance", [0]],
      ["measure.distance", [0, 1, 2]],
      ["measure.angle", [0, 1]],
      ["measure.dihedral", [0, 1, 2]],
      ["measure.distance", [1, 1]],
      ["measure.distance", [0, 42]],
      ["measure.distance", [0, -1]],
      ["measure.distance", [0, 1.5]],
    ] as const) {
      const content = await call(router, method, { atoms });
      expect(content.error?.code).toBe(-32602);
    }
  });

  it("refuses a dihedral whose middle atoms coincide", async () => {
    const { router } = sceneApp([
      [1, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
      [0, 1, 1],
    ]);
    const content = await call(router, "measure.dihedral", {
      atoms: [0, 1, 2, 3],
    });
    expect(content.error?.code).toBe(-32602);
  });
});

async function undo(app: MolvisApp): Promise<void> {
  await commands.execute("history.undo", app);
}

describe("edit.* commands", () => {
  // A chain 0–1–2–3 with bonds 0, 1, 2.
  const CHAIN: Point[] = [
    [0, 0, 0],
    [1.5, 0, 0],
    [3, 0, 0],
    [4.5, 0, 0],
  ];
  const BONDS: Array<[number, number]> = [
    [0, 1],
    [1, 2],
    [2, 3],
  ];

  it("deletes atoms with their bonds as one undo step", async () => {
    const { app, index, router } = sceneApp(CHAIN, BONDS);
    const content = await call(router, "edit.delete_atoms", { ids: [1, 2] });
    expect(content.result).toEqual({ success: true, atoms: 2, bonds: 3 });
    expect(index.metaRegistry.atoms.getMeta(1)).toBeNull();
    expect(index.metaRegistry.atoms.getMeta(2)).toBeNull();
    expect(index.topology.nBonds).toBe(0);
    expect(index.topology.nAtoms).toBe(2);

    await undo(app);
    expect(index.topology.nAtoms).toBe(4);
    expect(index.topology.nBonds).toBe(3);
    expect(index.metaRegistry.atoms.getMeta(2)?.position).toEqual({
      x: 3,
      y: 0,
      z: 0,
    });
    expect([...index.topology.incident(1)].sort()).toEqual([0, 1]);
    expect(app.commandManager.canUndo()).toBe(false);
  });

  it("deletes bonds and undo restores them", async () => {
    const { app, index, router } = sceneApp(CHAIN, BONDS);
    const content = await call(router, "edit.delete_bonds", {
      ids: [0, 2, 0],
    });
    expect(content.result).toEqual({ success: true, bonds: 2 });
    expect(index.topology.nBonds).toBe(1);
    expect(index.topology.nAtoms).toBe(4);

    await undo(app);
    expect(index.topology.nBonds).toBe(3);
    expect(index.metaRegistry.bonds.getMeta(2)).toMatchObject({
      atomId1: 2,
      atomId2: 3,
    });
  });

  it("sets the element and undo restores it", async () => {
    const { app, index, router } = sceneApp(CHAIN, BONDS);
    const content = await call(router, "edit.set_element", {
      ids: [0, 3],
      element: "n",
    });
    expect(content.result).toEqual({ success: true, atoms: 2, element: "N" });
    expect(index.metaRegistry.atoms.getMeta(0)?.element).toBe("N");
    expect(index.metaRegistry.atoms.getMeta(3)?.element).toBe("N");
    expect(index.metaRegistry.atoms.getMeta(1)?.element).toBe("C");

    await undo(app);
    expect(index.metaRegistry.atoms.getMeta(0)?.element).toBe("C");
    expect(index.metaRegistry.atoms.getMeta(3)?.element).toBe("C");
  });

  it("sets the bond order and undo restores it", async () => {
    const { app, index, router } = sceneApp(CHAIN, BONDS);
    const content = await call(router, "edit.set_bond_order", {
      ids: [1],
      order: 2,
    });
    expect(content.result).toEqual({ success: true, bonds: 1, order: 2 });
    expect(index.metaRegistry.bonds.getMeta(1)).toMatchObject({
      bondType: 2,
      bondNumber: 2,
      atomId1: 1,
      atomId2: 2,
    });

    await undo(app);
    expect(index.metaRegistry.bonds.getMeta(1)).toMatchObject({
      bondType: 1,
      bondNumber: 1,
    });
  });

  it("refuses unknown ids, empty lists and bad values as -32602", async () => {
    const { app, router } = sceneApp(CHAIN, BONDS);
    for (const [method, params] of [
      ["edit.delete_atoms", { ids: [] }],
      ["edit.delete_atoms", { ids: [0, 9] }],
      ["edit.delete_bonds", { ids: [7] }],
      ["edit.set_element", { ids: [0], element: "Xx" }],
      ["edit.set_element", { ids: [0] }],
      ["edit.set_bond_order", { ids: [0], order: 4 }],
      ["edit.set_bond_order", { ids: [0], order: 1.5 }],
    ] as const) {
      const content = await call(router, method, params);
      expect(content.error?.code).toBe(-32602);
    }
    expect(app.commandManager.canUndo()).toBe(false);
  });
});
