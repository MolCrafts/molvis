import { Vector3 } from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import { SceneIndex } from "../src/scene_index";

const RING_NORMAL = new Vector3(1, 2, 3).normalize();

/**
 * Put a benzene ring into the edit pool — topology plus atom meta, no meshes.
 * The ring is tilted off every coordinate axis so an axis-derived answer
 * cannot pass by coincidence.
 */
function editPoolBenzene(): { index: SceneIndex; positions: Vector3[] } {
  const index = new SceneIndex();
  const u = Vector3.Cross(RING_NORMAL, new Vector3(0, 0, 1)).normalize();
  const v = Vector3.Cross(RING_NORMAL, u);
  const radius = 1.397;

  const positions: Vector3[] = [];
  for (let k = 0; k < 6; k++) {
    const angle = (k * Math.PI) / 3;
    const c = radius * Math.cos(angle);
    const s = radius * Math.sin(angle);
    const position = new Vector3(
      u.x * c + v.x * s,
      u.y * c + v.y * s,
      u.z * c + v.z * s,
    );
    positions.push(position);
    index.topology.addAtom(k);
    index.metaRegistry.atoms.setEdit(k, {
      type: "atom",
      atomId: k,
      element: "C",
      position: { x: position.x, y: position.y, z: position.z },
    });
  }
  for (let k = 0; k < 6; k++) {
    index.topology.addBond(k, k, (k + 1) % 6);
  }
  return { index, positions };
}

describe("SceneIndex.bondPlaneAxis", () => {
  it("resolves a ring bond's offset axis into the ring plane", () => {
    const { index, positions } = editPoolBenzene();
    const out = new Vector3();

    for (let k = 0; k < 6; k++) {
      const p1 = positions[k];
      const p2 = positions[(k + 1) % 6];
      const dir = p2.subtract(p1).normalize();
      index.bondPlaneAxis(k, p1, (k + 1) % 6, p2, dir, out);

      expect(Vector3.Dot(out, RING_NORMAL)).toBeCloseTo(0, 6);
      expect(Vector3.Dot(out, dir)).toBeCloseTo(0, 6);
      expect(out.length()).toBeCloseTo(1, 6);
    }
  });

  it("uses the endpoint positions passed in, not the stored meta", () => {
    // A drag resolves the axis before the dragged atom's meta is updated, so
    // reading position back from meta would plane the bond off its old spot.
    const { index, positions } = editPoolBenzene();
    const dragged = positions[0].add(RING_NORMAL.scale(2.5));
    const partner = positions[1];
    const dir = partner.subtract(dragged).normalize();
    const out = new Vector3();

    index.bondPlaneAxis(0, dragged, 1, partner, dir, out);

    expect(Vector3.Dot(out, dir)).toBeCloseTo(0, 6);
    // The ring is no longer planar through atom 0, so the axis must have left
    // the original ring plane too.
    expect(Math.abs(Vector3.Dot(out, RING_NORMAL))).toBeGreaterThan(0.01);
  });

  it("falls back to a fixed axis for a lone bond", () => {
    const index = new SceneIndex();
    const p1 = new Vector3(0, 0, 0);
    const p2 = new Vector3(1.2, 0, 0);
    index.topology.addBond(0, 0, 1);
    const dir = p2.subtract(p1).normalize();
    const out = new Vector3();

    index.bondPlaneAxis(0, p1, 1, p2, dir, out);

    expect(Vector3.Dot(out, dir)).toBeCloseTo(0, 6);
    expect(out.length()).toBeCloseTo(1, 6);
  });
});

describe("SceneIndex topology lifetime", () => {
  /**
   * The draw order is the pipeline's, not the layers'. Bonds auto-attach
   * ahead of Particles today, so the bond layer registers first — if the atom
   * layer owns the topology reset, it wipes the edges that were just built and
   * `incident` answers empty for every atom (deleting an atom then
   * leaves its bonds on the canvas).
   */
  it("keeps bond edges when the bond layer registers before the atom layer", () => {
    const index = new SceneIndex();

    // Bond layer first — two bonds over three atoms.
    index.topology.addBond(0, 0, 1);
    index.topology.addBond(1, 1, 2);

    // Atom layer second, as the live pipeline orders it.
    index.registerAtomFrame({
      frame: null as never,
      mesh: { uniqueId: 1 } as never,
      block: { nrows: () => 3 } as never,
      buffers: new Map(),
    });

    expect([...index.topology.incident(1)].sort()).toEqual([0, 1]);
    expect([...index.topology.incident(0)]).toEqual([0]);
  });
});

describe("SceneIndex render identity", () => {
  it("maps compressed atoms and edits through distinct render slots", () => {
    const index = new SceneIndex();
    index.meshRegistry.registerAtomLayer({ uniqueId: 7 } as never);
    const state = index.meshRegistry.getAtomState()!;
    state.setFrameData(new Map(), 2, Uint32Array.of(1, 2));
    state.append(9, new Map());
    for (const id of [1, 2, 9])
      index.metaRegistry.atoms.setEdit(id, {
        type: "atom",
        atomId: id,
        element: "C",
        position: { x: id, y: 0, z: 0 },
      });
    expect(index.getSelectionKeyForAtom(0)).toBeNull();
    expect(index.getSelectionKeyForAtom(2)).toBe("7:1");
    expect(index.getMeta(7, 1)).toMatchObject({ atomId: 2 });
    expect(index.getMeta(7, 2)).toMatchObject({ atomId: 9 });
  });

  it("resolves each multi-order bond render slot to its logical metadata", () => {
    const index = new SceneIndex();
    index.meshRegistry.registerBondLayer({ uniqueId: 8 } as never);
    index.meshRegistry
      .getBondState()!
      .setFrameData(new Map(), 4, Uint32Array.of(0, 0, 1, 1));
    for (const id of [0, 1])
      index.metaRegistry.bonds.setEdit(id, {
        type: "bond",
        bondId: id,
        atomId1: id,
        atomId2: id + 1,
        bondType: 2,
        bondNumber: 2,
        start: { x: id, y: 0, z: 0 },
        end: { x: id + 1, y: 0, z: 0 },
      });
    expect(index.getMeta(8, 2)).toMatchObject({ bondId: 1 });
    expect(index.getMeta(8, 3)).toMatchObject({ bondId: 1 });
    expect(index.getSelectionKeysForBond(2)).toEqual([]);
  });
});

describe("SceneIndex topology", () => {
  it("moves a re-registered bond id off its old atoms", () => {
    const index = new SceneIndex();
    index.topology.addBond(7, 1, 2);
    index.topology.addBond(7, 3, 4);
    expect(Array.from(index.topology.incident(1))).toEqual([]);
    expect(Array.from(index.topology.incident(3))).toEqual([7]);
    expect(Array.from(index.topology.endpoints(7) ?? [])).toEqual([3, 4]);
    expect(index.topology.nBonds).toBe(1);
  });

  it("keeps every other id when an atom leaves", () => {
    const index = new SceneIndex();
    index.topology.addAtoms(Uint32Array.of(10, 20, 30));
    index.topology.addBonds(
      Uint32Array.of(0, 1),
      Uint32Array.of(10, 20),
      Uint32Array.of(20, 30),
    );
    expect(Array.from(index.topology.removeAtom(20))).toEqual([0, 1]);
    expect(index.topology.nAtoms).toBe(2);
    expect(index.topology.degree(30)).toBe(0);
    index.clear();
    expect(index.topology.nAtoms).toBe(0);
  });
});
