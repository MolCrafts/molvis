import { readFileSync } from "node:fs";
import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import { readFrames } from "../../src/io/reader";
import { BoundaryModifier } from "../../src/modifiers/BoundaryModifier";
import { ComputeBondsModifier } from "../../src/modifiers/ComputeBondsModifier";
import type { PipelineContext } from "../../src/pipeline/types";
import "../setup_wasm";

/**
 * COD 9011998: silicon as its asymmetric unit — one site at the origin,
 * labelled "Si" with no type symbol — plus the 192 operators of F d -3 m.
 */
const SILICON = readFileSync(
  new URL("../fixtures/si_cod_9011998.cif", import.meta.url),
  "utf8",
);

const CTX = {} as PipelineContext;

function readOne(text: string, name: string): Frame {
  const [frame, ...rest] = readFrames(text, name);
  for (const f of rest) f.free();
  return frame;
}

function nAtoms(frame: Frame): number {
  return frame.has("atoms") ? frame.get("atoms").nRows : 0;
}

function nBonds(frame: Frame): number {
  return frame.has("bonds") ? frame.get("bonds").nRows : 0;
}

describe("a CIF crystal, as VESTA shows it", () => {
  it("reads silicon as its 8-atom cell, species from the labels", () => {
    const cell = readOne(SILICON, "Si-COD-9011998.cif");
    try {
      expect(nAtoms(cell)).toBe(8);
      const element = cell.get("atoms").copy("element") as string[];
      expect([...element]).toEqual(Array(8).fill("Si"));
    } finally {
      cell.free();
    }
  });

  it("draws the boundary: corner and face copies make 18 atoms", () => {
    const cell = readOne(SILICON, "Si-COD-9011998.cif");
    const boundary = new BoundaryModifier();
    try {
      expect(boundary.matches(cell)).toBe(true);
      const shown = boundary.apply(cell, CTX);
      expect(nAtoms(shown)).toBe(18);
      // The copies make a finite cluster: bond search must not wrap.
      expect([...shown.box!.pbc()]).toEqual([false, false, false]);
    } finally {
      cell.free();
    }
  });

  it("bonds on demand: Create bonds after Boundary finds the 16 Si–Si bonds", () => {
    const cell = readOne(SILICON, "Si-COD-9011998.cif");
    try {
      const shown = new BoundaryModifier().apply(cell, CTX);
      const bonds = new ComputeBondsModifier();
      bonds.criterion = "covalent";
      // Each of the 4 interior atoms bonds its 4 tetrahedral neighbours.
      expect(nBonds(bonds.apply(shown, CTX))).toBe(16);
    } finally {
      cell.free();
    }
  });

  it("a wider reach shows more of the neighbouring cells", () => {
    const cell = readOne(SILICON, "Si-COD-9011998.cif");
    try {
      const wide = new BoundaryModifier();
      wide.reach = 1.5;
      expect(nAtoms(wide.apply(cell, CTX))).toBeGreaterThan(18);
    } finally {
      cell.free();
    }
  });

  it("fails loudly on a cell the core refuses, not drawn without copies", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("element", ["Si"]);
    frame.set("atoms", atoms);
    frame.box = new Box(
      Cell.lengths(new Float64Array([5, 5, 5])),
      new Float64Array([0, 0, 0]),
      [true, true, true],
    );
    try {
      expect(() => new BoundaryModifier().apply(frame, CTX)).toThrow();
    } finally {
      frame.free();
    }
  });

  it("leaves what is not a crystal cell alone", () => {
    const boundary = new BoundaryModifier();
    // A deposited macromolecular model keeps its atoms and is no cell.
    const model = readOne(modelCif(-1.0), "model.cif");
    // Nor is one whose atoms all happen to lie inside the cell: it keeps
    // its operators, so its atoms are not the cell's content.
    const inside = readOne(modelCif(1.0), "inside.cif");
    // A simulation frame: a periodic box, no crystal symmetry.
    const md = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([0, 5]));
    atoms.set("y", new Float64Array([0, 5]));
    atoms.set("z", new Float64Array([0, 5]));
    md.set("atoms", atoms);
    md.box = new Box(
      Cell.lengths(new Float64Array([10, 10, 10])),
      new Float64Array([0, 0, 0]),
      [true, true, true],
    );
    try {
      expect(nAtoms(model)).toBe(2);
      expect(boundary.matches(model)).toBe(false);
      expect(boundary.matches(inside)).toBe(false);
      expect(boundary.matches(md)).toBe(false);
    } finally {
      model.free();
      inside.free();
      md.free();
    }
  });
});

/** A two-atom mmCIF model in a 40 Å cell with two operators, its first atom at `x`. */
function modelCif(x: number): string {
  return `data_model
_cell.length_a 40
_cell.length_b 40
_cell.length_c 40
_cell.angle_alpha 90
_cell.angle_beta 90
_cell.angle_gamma 90
loop_
_symmetry_equiv.id
_symmetry_equiv.pos_as_xyz
1 'x,y,z'
2 '-x,-y,-z'
loop_
_atom_site.id
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_seq_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
1 N N GLY A 1 ${x.toFixed(1)} 1.0 1.0
2 C CA GLY A 1 0.5 1.0 1.0
`;
}
