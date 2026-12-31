import { toDomainUint } from "@molcrafts/molvis-core";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { AddHydrogensModifier } from "../../src/modifiers/AddHydrogensModifier";
import { GenerateConformerModifier } from "../../src/modifiers/GenerateConformerModifier";
import { createDefaultContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";

/** Ethanol's heavy atoms as a drawing enters the pipeline: flat (z = 0), no hydrogens, species as symbols. */
function drawnEthanol(): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("element", ["C", "C", "O"]);
  atoms.set("x", new Float64Array([0, 1.54, 2.31]));
  atoms.set("y", new Float64Array([0, 0, 1.33]));
  atoms.set("z", new Float64Array([0, 0, 0]));
  frame.set("atoms", atoms);
  const bonds = new Block();
  bonds.set("atomi", toDomainUint([0, 1]));
  bonds.set("atomj", toDomainUint([1, 2]));
  bonds.set("bond_type", toDomainUint([1, 1]));
  bonds.set("bond_number", toDomainUint([1, 1]));
  frame.set("bonds", bonds);
  return frame;
}

/** The steps read nothing from the context; it is built for the frame as the pipeline would. */
const contextFor = (frame: Frame) =>
  createDefaultContext(frame, {} as MolecularObject);

function elements(frame: Frame): string[] {
  const atoms = frame.get("atoms");
  if (atoms.has("element")) return atoms.copy("element") as string[];
  const z = atoms.copy("atomic_number") as BigUint64Array;
  return Array.from(z, (n) =>
    n === 1n ? "H" : n === 6n ? "C" : n === 8n ? "O" : "?",
  );
}

describe("AddHydrogensModifier", () => {
  it("caps ethanol's three heavy atoms with its six hydrogens", () => {
    const out = new AddHydrogensModifier().apply(
      drawnEthanol(),
      contextFor(drawnEthanol()),
    );

    const species = elements(out);
    expect(species.filter((e) => e === "H")).toHaveLength(6);
    expect(species.filter((e) => e !== "H")).toEqual(["C", "C", "O"]);
    // Each hydrogen is bonded: 2 heavy-atom bonds + 6 X–H bonds.
    expect(out.get("bonds").nRows).toBe(8);
  });

  it("does not write the species it needs into its input", () => {
    const input = drawnEthanol();
    new AddHydrogensModifier().apply(input, contextFor(input));
    expect(input.get("atoms").has("atomic_number")).toBe(false);
    expect(input.get("atoms").nRows).toBe(3);
  });
});

describe("GenerateConformerModifier", () => {
  it("lifts a flat drawing into 3D, keeping its atoms", () => {
    const withH = new AddHydrogensModifier().apply(
      drawnEthanol(),
      contextFor(drawnEthanol()),
    );
    const out = new GenerateConformerModifier().apply(withH, contextFor(withH));

    const atoms = out.get("atoms");
    expect(atoms.nRows).toBe(9);
    const z = atoms.copy("z") as Float64Array;
    // A tetrahedral carbon's hydrogens cannot all lie in one plane.
    expect(Math.max(...z) - Math.min(...z)).toBeGreaterThan(0.5);
  });

  it("gives the same conformer for the same seed", () => {
    const one = new GenerateConformerModifier().apply(
      drawnEthanol(),
      contextFor(drawnEthanol()),
    );
    const two = new GenerateConformerModifier().apply(
      drawnEthanol(),
      contextFor(drawnEthanol()),
    );
    expect(Array.from(one.get("atoms").copy("x") as Float64Array)).toEqual(
      Array.from(two.get("atoms").copy("x") as Float64Array),
    );
  });
});

describe("GenerateConformerModifier placement", () => {
  it("keeps the molecule where it was: the embedding changes its shape only", () => {
    const input = drawnEthanol();
    const out = new GenerateConformerModifier().apply(input, contextFor(input));
    const centroid = (frame: Frame, axis: string) => {
      const v = frame.get("atoms").copy(axis) as Float64Array;
      return v.reduce((a, b) => a + b, 0) / v.length;
    };
    for (const axis of ["x", "y", "z"]) {
      expect(centroid(out, axis)).toBeCloseTo(centroid(input, axis), 9);
    }
  });
});

describe("GenerateConformerModifier with separate molecules", () => {
  it("keeps each molecule where it was drawn", () => {
    // Ethanol at the origin and a lone oxygen 8 Å to its right.
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("element", ["C", "C", "O", "O"]);
    atoms.set("x", new Float64Array([0, 1.54, 2.31, 10]));
    atoms.set("y", new Float64Array([0, 0, 1.33, 0]));
    atoms.set("z", new Float64Array([0, 0, 0, 0]));
    frame.set("atoms", atoms);
    frame.set("bonds", drawnEthanol().get("bonds"));
    const out = new GenerateConformerModifier().apply(frame, contextFor(frame));
    const x = out.get("atoms").copy("x") as Float64Array;
    // The lone atom is its own fragment: it stays exactly where it was drawn.
    expect(x[3]).toBeCloseTo(10, 9);
    // Ethanol stays around the origin, not hundreds of Å away.
    expect(Math.max(...Array.from(x.slice(0, 3)).map(Math.abs))).toBeLessThan(
      5,
    );
  });
});
