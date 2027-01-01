import { describe, expect, it } from "@rstest/core";
import { parseSmiles, writeSmiles } from "../src/smiles";

describe("Sketch SMILES formal charges", () => {
  function writeIon(charge: number) {
    return writeSmiles({
      atoms: [{ element: "N", charge, x: 0, y: 0 }],
      bonds: [],
    });
  }

  for (const charge of [-9, -1, 0, 1, 9]) {
    it(`round-trips a charge of ${charge}`, () => {
      const { atoms, bonds } = parseSmiles(writeIon(charge));
      expect(atoms).toHaveLength(1);
      expect(atoms[0].element).toBe("N");
      expect(atoms[0].charge ?? 0).toBe(charge);
      expect(bonds).toHaveLength(0);
    });
  }

  for (const charge of [-128, -10, 10, 127]) {
    it(`rejects a charge of ${charge} that the SMILES reader cannot parse`, () => {
      expect(() => writeIon(charge)).toThrow();
    });
  }
});

describe("Sketch SMILES drawn hydrogen atoms", () => {
  for (const element of ["H", "h"]) {
    it(`keeps isolated ${element} as an atom`, () => {
      const text = writeSmiles({
        atoms: [{ element, x: 0, y: 0 }],
        bonds: [],
      });
      const { atoms, bonds } = parseSmiles(text);
      expect(atoms.map((atom) => atom.element)).toEqual(["H"]);
      expect(bonds).toHaveLength(0);
    });

    it(`keeps the bond to ${element} separate from label hydrogens`, () => {
      const text = writeSmiles({
        atoms: [
          { element: "O", x: 0, y: 0, hydrogens: 1 },
          { element, x: 1, y: 0 },
        ],
        bonds: [{ i: 0, j: 1, order: 1 }],
      });
      const { atoms, bonds } = parseSmiles(text);
      expect(atoms.map((atom) => atom.element).sort()).toEqual(["H", "O"]);
      expect(atoms.find((atom) => atom.element === "O")?.hydrogens).toBe(1);
      expect(bonds).toHaveLength(1);
      expect(bonds[0].order).toBe(1);
    });
  }
});

describe("Sketch SMILES bond orders", () => {
  for (const text of ["[Mo]$[Mo]", "[Re+3]$[Re+3]", "C1CC$1", "C$1CC1"]) {
    it(`rejects the quadruple bond in ${text} instead of drawing a triple`, () => {
      expect(() => parseSmiles(text)).toThrow();
    });
  }

  for (const [text, order] of [
    ["CC", 1],
    ["C=C", 2],
    ["C#C", 3],
  ] as const) {
    it(`preserves the supported bond order in ${text}`, () => {
      const { bonds } = parseSmiles(writeSmiles(parseSmiles(text)));
      expect(bonds).toHaveLength(1);
      expect(bonds[0].order).toBe(order);
    });
  }
});
