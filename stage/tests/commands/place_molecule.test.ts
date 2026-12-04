import { Vector3 } from "@babylonjs/core";
import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import type { MolvisApp } from "../../src/app";
import { PlaceMoleculeCommand } from "../../src/commands/place_molecule";
import type { PlacementBasis } from "../../src/mode/placement_orientation";
import { System } from "../../src/system";

/**
 * PlaceMoleculeCommand must center the template on the click target — the same
 * screen-plane hit used for empty-canvas atom placement (SMILES / sketch /
 * download pending molecules).
 */
describe("PlaceMoleculeCommand", () => {
  it("centers the molecule on the click target", async () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("element", ["C", "O"]);
    // Two atoms centered at (1, 2, 3) before placement.
    atoms.set("x", new Float64Array([0, 2]));
    atoms.set("y", new Float64Array([2, 2]));
    atoms.set("z", new Float64Array([3, 3]));
    frame.set("atoms", atoms);

    const placed: Array<{ x: number; y: number; z: number; element: string }> =
      [];
    let nextAtomId = 10;

    const mockApp = {
      world: {
        sceneIndex: {
          getNextAtomId: () => nextAtomId++,
          getNextBondId: () => 100,
        },
      },
      artist: {
        async drawAtom(
          position: Vector3,
          options: { element: string; atomId?: number },
        ) {
          placed.push({
            x: position.x,
            y: position.y,
            z: position.z,
            element: options.element,
          });
          return { atomId: options.atomId ?? 0, meshId: 0 };
        },
        async drawBond() {
          return { bondId: 0, meshId: 0 };
        },
      },
    } as unknown as MolvisApp;

    const target = new Vector3(10, 20, 30);
    await new PlaceMoleculeCommand(mockApp, frame, target).do();

    expect(placed).toHaveLength(2);
    expect(placed[0].element).toBe("C");
    expect(placed[1].element).toBe("O");

    // Center of placed atoms equals the click target.
    const cx = (placed[0].x + placed[1].x) / 2;
    const cy = (placed[0].y + placed[1].y) / 2;
    const cz = (placed[0].z + placed[1].z) / 2;
    expect(cx).toBeCloseTo(10, 6);
    expect(cy).toBeCloseTo(20, 6);
    expect(cz).toBeCloseTo(30, 6);

    // Relative geometry preserved (C–O separation of 2 along x).
    expect(placed[1].x - placed[0].x).toBeCloseTo(2, 6);
    expect(placed[1].y - placed[0].y).toBeCloseTo(0, 6);
    expect(placed[1].z - placed[0].z).toBeCloseTo(0, 6);

    frame.free();
  });

  it("places a single-atom template exactly at the click (atom path)", async () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("element", ["N"]);
    atoms.set("x", new Float64Array([100]));
    atoms.set("y", new Float64Array([-50]));
    atoms.set("z", new Float64Array([7]));
    frame.set("atoms", atoms);

    const placed: Vector3[] = [];
    const mockApp = {
      world: {
        sceneIndex: {
          getNextAtomId: () => 1,
          getNextBondId: () => 1,
        },
      },
      artist: {
        async drawAtom(position: Vector3) {
          placed.push(position.clone());
          return { atomId: 1, meshId: 0 };
        },
      },
    } as unknown as MolvisApp;

    const target = new Vector3(1.5, -2.25, 0.5);
    await new PlaceMoleculeCommand(mockApp, frame, target).do();

    expect(placed).toHaveLength(1);
    expect(placed[0].x).toBeCloseTo(1.5, 6);
    expect(placed[0].y).toBeCloseTo(-2.25, 6);
    expect(placed[0].z).toBeCloseTo(0.5, 6);

    frame.free();
  });

  it("can stamp the same Frame template at multiple targets (reuse)", async () => {
    // EditMode keeps pendingMolecule armed and reuses one Frame for each
    // canvas click; PlaceMoleculeCommand must only read the Frame.
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("element", ["C", "O"]);
    atoms.set("x", new Float64Array([0, 2]));
    atoms.set("y", new Float64Array([0, 0]));
    atoms.set("z", new Float64Array([0, 0]));
    frame.set("atoms", atoms);

    const placed: Array<{ x: number; y: number; z: number }> = [];
    let nextAtomId = 1;
    const mockApp = {
      world: {
        sceneIndex: {
          getNextAtomId: () => nextAtomId++,
          getNextBondId: () => 100,
        },
      },
      artist: {
        async drawAtom(position: Vector3) {
          placed.push({ x: position.x, y: position.y, z: position.z });
          return { atomId: 0, meshId: 0 };
        },
        async drawBond() {
          return { bondId: 0, meshId: 0 };
        },
      },
    } as unknown as MolvisApp;

    await new PlaceMoleculeCommand(mockApp, frame, new Vector3(0, 0, 0)).do();
    await new PlaceMoleculeCommand(mockApp, frame, new Vector3(10, 0, 0)).do();

    expect(placed).toHaveLength(4);
    // First stamp centered at origin (atoms at −1 and +1 on x).
    expect((placed[0].x + placed[1].x) / 2).toBeCloseTo(0, 6);
    // Second stamp centered at x=10.
    expect((placed[2].x + placed[3].x) / 2).toBeCloseTo(10, 6);
  });

  it("orients template axes onto a camera-facing basis", async () => {
    // Template C–O along +x, z=0. Camera looks along −X so screen right is +Z:
    // the bond should land along +Z after orientation.
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("element", ["C", "O"]);
    atoms.set("x", new Float64Array([0, 2]));
    atoms.set("y", new Float64Array([0, 0]));
    atoms.set("z", new Float64Array([0, 0]));
    frame.set("atoms", atoms);

    const placed: Array<{ x: number; y: number; z: number }> = [];
    let nextAtomId = 1;
    const mockApp = {
      world: {
        sceneIndex: {
          getNextAtomId: () => nextAtomId++,
          getNextBondId: () => 100,
        },
      },
      artist: {
        async drawAtom(position: Vector3) {
          placed.push({ x: position.x, y: position.y, z: position.z });
          return { atomId: 0, meshId: 0 };
        },
        async drawBond() {
          return { bondId: 0, meshId: 0 };
        },
      },
    } as unknown as MolvisApp;

    const basis: PlacementBasis = {
      right: new Vector3(0, 0, 1),
      up: new Vector3(0, 1, 0),
      out: new Vector3(1, 0, 0),
    };
    const target = new Vector3(5, 5, 5);
    await new PlaceMoleculeCommand(mockApp, frame, target, basis).do();

    expect(placed).toHaveLength(2);
    const cx = (placed[0].x + placed[1].x) / 2;
    const cy = (placed[0].y + placed[1].y) / 2;
    const cz = (placed[0].z + placed[1].z) / 2;
    expect(cx).toBeCloseTo(5, 6);
    expect(cy).toBeCloseTo(5, 6);
    expect(cz).toBeCloseTo(5, 6);

    // Relative C→O was (2,0,0) → maps to 2 * right = (0,0,2)
    expect(placed[1].x - placed[0].x).toBeCloseTo(0, 6);
    expect(placed[1].y - placed[0].y).toBeCloseTo(0, 6);
    expect(placed[1].z - placed[0].z).toBeCloseTo(2, 6);

    frame.free();
  });
});

/** Two atoms whose centroid is (1, 1, 1), optionally in a cubic cell. */
function templateFrame(edge?: number): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("element", ["Li", "O"]);
  atoms.set("x", new Float64Array([0, 2]));
  atoms.set("y", new Float64Array([1, 1]));
  atoms.set("z", new Float64Array([1, 1]));
  frame.set("atoms", atoms);
  if (edge !== undefined) {
    frame.box = new Box(
      Cell.lengths(new Float64Array([edge, edge, edge])),
      new Float64Array([0, 0, 0]),
      [true, true, true],
    );
  }
  return frame;
}

/** Cell of the scene HEAD as plain numbers, or null when it has none. */
function headCell(
  system: System,
): { lengths: number[]; origin: number[] } | null {
  const box = system.frame.box;
  if (!box) return null;
  try {
    const lengths = box.lengths();
    const origin = box.origin();
    try {
      return {
        lengths: Array.from(lengths.toCopy()),
        origin: Array.from(origin.toCopy()),
      };
    } finally {
      lengths.free();
      origin.free();
    }
  } finally {
    box.free();
  }
}

/** App with a real System (the scene HEAD) and a recording box renderer. */
function boxedApp() {
  const system = new System();
  const drawnBoxes: Array<number[] | null> = [];
  let nextAtomId = 0;
  const app = {
    system,
    modifierPipeline: { modifiers: () => [] },
    styleManager: { getShowBox: () => true },
    world: {
      sceneIndex: {
        getNextAtomId: () => nextAtomId++,
        getNextBondId: () => 0,
      },
    },
    artist: {
      async drawAtom(_position: Vector3, options: { atomId?: number }) {
        return { atomId: options.atomId ?? 0, meshId: 0 };
      },
      async drawBond() {
        return { bondId: 0, meshId: 0 };
      },
      drawBox(box: Box | undefined) {
        if (!box) {
          drawnBoxes.push(null);
          return;
        }
        const lengths = box.lengths();
        drawnBoxes.push(Array.from(lengths.toCopy()));
        lengths.free();
      },
    },
  } as unknown as MolvisApp;
  return { app, system, drawnBoxes };
}

describe("PlaceMoleculeCommand with a boxed frame", () => {
  it("makes the frame's box the scene cell and shows it", async () => {
    const { app, system, drawnBoxes } = boxedApp();
    const frame = templateFrame(12);
    // Centroid target: absolute coordinates (the draw_frame path).
    await new PlaceMoleculeCommand(app, frame, new Vector3(1, 1, 1)).do();

    expect(headCell(system)).toEqual({
      lengths: [12, 12, 12],
      origin: [0, 0, 0],
    });
    expect(drawnBoxes).toEqual([[12, 12, 12]]);
    frame.free();
  });

  it("undo restores the previous cell and redo reapplies the new one", async () => {
    const { app, system, drawnBoxes } = boxedApp();
    const first = templateFrame(8);
    const second = templateFrame(12);
    await new PlaceMoleculeCommand(app, first, new Vector3(1, 1, 1)).do();
    const placeSecond = new PlaceMoleculeCommand(
      app,
      second,
      new Vector3(1, 1, 1),
    );
    await placeSecond.do();
    expect(headCell(system)?.lengths).toEqual([12, 12, 12]);

    await placeSecond.undo();
    expect(headCell(system)?.lengths).toEqual([8, 8, 8]);

    await placeSecond.do();
    expect(headCell(system)?.lengths).toEqual([12, 12, 12]);
    expect(drawnBoxes).toEqual([
      [8, 8, 8],
      [12, 12, 12],
      [8, 8, 8],
      [12, 12, 12],
    ]);
    first.free();
    second.free();
  });

  it("undo of the first boxed placement leaves the scene without a cell", async () => {
    const { app, system, drawnBoxes } = boxedApp();
    const frame = templateFrame(10);
    const place = new PlaceMoleculeCommand(app, frame, new Vector3(1, 1, 1));
    await place.do();
    await place.undo();
    expect(headCell(system)).toBeNull();
    expect(drawnBoxes.at(-1)).toBeNull();
    frame.free();
  });

  it("moves the cell with the atoms when placed off its own coordinates", async () => {
    const { app, system } = boxedApp();
    const frame = templateFrame(10);
    await new PlaceMoleculeCommand(app, frame, new Vector3(11, 21, 31)).do();
    // Centroid (1,1,1) lands on (11,21,31): the origin shifts by (10,20,30).
    expect(headCell(system)?.origin).toEqual([10, 20, 30]);
    frame.free();
  });

  it("leaves the scene cell alone for a frame without a box", async () => {
    const { app, system, drawnBoxes } = boxedApp();
    await new PlaceMoleculeCommand(
      app,
      templateFrame(9),
      new Vector3(1, 1, 1),
    ).do();
    await new PlaceMoleculeCommand(
      app,
      templateFrame(),
      new Vector3(1, 1, 1),
    ).do();
    expect(headCell(system)?.lengths).toEqual([9, 9, 9]);
    expect(drawnBoxes).toHaveLength(1);
  });
});
