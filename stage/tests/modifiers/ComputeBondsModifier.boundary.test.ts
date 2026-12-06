import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import {
  BOUNDARY_REACH_META,
  BoundaryModifier,
  isBoundaryCluster,
} from "../../src/modifiers/BoundaryModifier";
import {
  type BondPairSpec,
  ComputeBondsModifier,
} from "../../src/modifiers/ComputeBondsModifier";
import { createDefaultContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";

const EDGE = 10;

/** A periodic 10 Å cube holding `elements` at `coords` (flat xyz). */
function cell(elements: string[], coords: number[]): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", Float64Array.from(coords.filter((_, i) => i % 3 === 0)));
  atoms.set("y", Float64Array.from(coords.filter((_, i) => i % 3 === 1)));
  atoms.set("z", Float64Array.from(coords.filter((_, i) => i % 3 === 2)));
  atoms.set("element", elements);
  atoms.set(
    "charge",
    Float64Array.from(elements, (_, i) => i),
  );
  frame.set("atoms", atoms);
  frame.box = new Box(
    Cell.lengths(new Float64Array([EDGE, EDGE, EDGE])),
    new Float64Array([0, 0, 0]),
    [true, true, true],
  );
  return frame;
}

/**
 * A Zr 0.5 Å inside the x = 0 face with its six O at 2 Å; the −x one sits
 * across the face, at x = 8.5 in the cell. A lone Li at the centre has one O
 * at 2 Å across the y = 0 face.
 */
function zrNearFace(): Frame {
  return cell(
    ["Zr", "O", "O", "O", "O", "O", "O", "Li", "O"],
    [
      0.5, 5, 5, 8.5, 5, 5, 2.5, 5, 5, 0.5, 7, 5, 0.5, 3, 5, 0.5, 5, 7, 0.5, 5,
      3, 5, 0.5, 2, 5, 8.5, 2,
    ],
  );
}

const ZR_O = { a1: "Zr", a2: "O", min: 0, max: 2.4, polyhedra: true };
const LI_O = { a1: "Li", a2: "O", min: 0, max: 2.4, polyhedra: false };

/**
 * `frame`, marked as a Boundary cluster, through Create bonds with the pair
 * `specs`: its atoms gain the partners the boundary cut off.
 */
function withBoundaryLigands(
  frame: Frame,
  specs: readonly BondPairSpec[],
): Frame {
  frame.setMeta(BOUNDARY_REACH_META, 0.01);
  const bonds = new ComputeBondsModifier();
  bonds.fromProjectParams({ criterion: "pairs", pairs: [...specs] });
  return bonds.apply(frame, createDefaultContext(frame, {} as MolecularObject));
}

function xs(frame: Frame): number[] {
  return [...(frame.get("atoms").view("x") as Float64Array)];
}

describe("Create bonds on a Boundary cluster (VESTA boundary mode 2)", () => {
  it("Boundary marks its cluster; a plain periodic frame is not one", () => {
    const frame = zrNearFace();
    const shown = new BoundaryModifier().apply(
      frame,
      createDefaultContext(frame, {} as MolecularObject),
    );
    expect(isBoundaryCluster(shown)).toBe(true);
    expect(shown.getMeta(BOUNDARY_REACH_META)).toBe(0.01);
    expect(isBoundaryCluster(frame)).toBe(false);
  });

  it("adds the partners across the boundary, every column copied", () => {
    const shown = withBoundaryLigands(zrNearFace(), [ZR_O, LI_O]);
    const atoms = shown.get("atoms");
    expect(atoms.nRows).toBe(11);
    // Zr's −x oxygen at x = −1.5, a copy of row 1.
    expect(xs(shown)[9]).toBeCloseTo(-1.5);
    expect((atoms.copy("element") as string[])[9]).toBe("O");
    expect((atoms.view("charge") as Float64Array)[9]).toBe(1);
    // Li's oxygen across y = 0, a copy of row 8 at y = −1.5.
    expect((atoms.view("y") as Float64Array)[10]).toBeCloseTo(-1.5);
    expect((atoms.view("charge") as Float64Array)[10]).toBe(8);
  });

  it("never adds an A1 atom from outside the boundary", () => {
    // O near the x = 10 face: its Zr partner lies across it.
    const frame = cell(["O", "Zr"], [9.5, 5, 5, 1.5, 5, 5]);
    const shown = withBoundaryLigands(frame, [ZR_O]);
    // Zr (inside) gains its O image at x = −0.5; no Zr image is added.
    const elements = shown.get("atoms").copy("element") as string[];
    expect([...elements]).toEqual(["O", "Zr", "O"]);
    expect(xs(shown)[2]).toBeCloseTo(-0.5);
  });

  it("reaches partners more than one cell away with a window longer than the cell", () => {
    // A 2 Å cluster cell: Ti at its centre, O 0.9 Å below. Ti–O at
    // 4.85–4.95 Å are the O images (0, 0, −2) at 4.9 Å and (±2, 0, −1),
    // (0, ±2, −1) at √(16 + 2.9²) ≈ 4.94 Å — none within one cell.
    const frame = cell(["Ti", "O"], [1, 1, 1, 1, 1, 0.1]);
    frame.box = new Box(
      Cell.lengths(new Float64Array([2, 2, 2])),
      new Float64Array([0, 0, 0]),
      [false, false, false],
    );
    const far = { a1: "Ti", a2: "O", min: 4.85, max: 4.95, polyhedra: false };
    const atoms = withBoundaryLigands(frame, [far]).get("atoms");
    const axis = (name: string) => [...(atoms.view(name) as Float64Array)];
    const [x, y, z] = ["x", "y", "z"].map(axis);
    const copies = new Set(
      [2, 3, 4, 5, 6].map((r) =>
        [x[r], y[r], z[r]].map((v) => Math.round(v * 10) / 10).join(","),
      ),
    );
    expect(atoms.nRows).toBe(7);
    expect(copies).toEqual(
      new Set(["1,1,-3.9", "5,1,-1.9", "-3,1,-1.9", "1,5,-1.9", "1,-3,-1.9"]),
    );
  });

  it("adds no atom when no partner is missing", () => {
    const frame = cell(["Zr", "O"], [5, 5, 5, 7, 5, 5]);
    expect(withBoundaryLigands(frame, [ZR_O]).get("atoms").nRows).toBe(2);
  });

  it("Create bonds after Boundary draws whole polyhedra and their bonds", () => {
    const frame = zrNearFace();
    const app = {} as MolecularObject;
    const shown = new BoundaryModifier().apply(
      frame,
      createDefaultContext(frame, app),
    );
    const bonds = new ComputeBondsModifier();
    bonds.fromProjectParams({ criterion: "pairs", pairs: [ZR_O, LI_O] });
    const context = createDefaultContext(shown, app);
    const out = bonds.apply(shown, context);

    expect(out.get("atoms").nRows).toBe(11);
    // Six Zr–O and one Li–O, none wrapped across the cell.
    expect(out.get("bonds").nRows).toBe(7);
    const [octahedron] = context.polyhedra.get(bonds.id) ?? [];
    expect(octahedron.vertices.length / 3).toBe(6);
    expect(octahedron.triangles.length / 3).toBe(8);
  });

  it("leaves a periodic frame to minimum-image search", () => {
    const frame = zrNearFace();
    const bonds = new ComputeBondsModifier();
    bonds.fromProjectParams({ criterion: "pairs", pairs: [ZR_O] });
    const out = bonds.apply(
      frame,
      createDefaultContext(frame, {} as MolecularObject),
    );
    expect(out.get("atoms").nRows).toBe(9);
    expect(out.get("bonds").nRows).toBe(6);
  });

  it("searches a 10k-atom cluster by cell list, not pair by pair", () => {
    // A 48 Å rock-salt grid of Zr and O, 2 Å apart: 13 824 atoms. Every
    // atom on a face misses partners across it.
    const edge = 48;
    const step = 2;
    const elements: string[] = [];
    const coords: number[] = [];
    for (let i = 0; i < edge / step; i++) {
      for (let j = 0; j < edge / step; j++) {
        for (let k = 0; k < edge / step; k++) {
          elements.push((i + j + k) % 2 === 0 ? "Zr" : "O");
          coords.push(i * step, j * step, k * step);
        }
      }
    }
    const frame = cell(elements, coords);
    frame.box = new Box(
      Cell.lengths(new Float64Array([edge, edge, edge])),
      new Float64Array([0, 0, 0]),
      [false, false, false],
    );
    const started = performance.now();
    const shown = withBoundaryLigands(frame, [ZR_O]);
    const elapsed = performance.now() - started;
    // The grid stops at 46 Å, so a Zr on any of the 6 faces gains the O
    // across it: one per face Zr.
    const faceZr = (edge / step) ** 2 / 2;
    expect(shown.get("atoms").nRows).toBe(elements.length + 6 * faceZr);
    // Pair by pair this is ~1.3e9 distance checks (tens of seconds).
    expect(elapsed).toBeLessThan(5000);
  });
});
