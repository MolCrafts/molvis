import "../setup_wasm";
import { toDomainUint } from "@molcrafts/molvis-core";
import { Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import { atomLabels } from "../../src/analysis/panel_inputs";

describe("Voronoi atom labels", () => {
  it("uses the requested column, otherwise tries element, mol_id and type in order", () => {
    const frame = new Frame();
    try {
      const atoms = frame.createBlock("atoms");
      atoms.set("type", ["Z", "A", "Z", "B"]);
      expect([...atomLabels(frame)]).toEqual([0, 1, 0, 2]);
      atoms.set("mol_id", toDomainUint([5, 5, 7, 7]));
      expect([...atomLabels(frame)]).toEqual([5, 5, 7, 7]);
      atoms.set("element", ["O", "C", "H", "H"]);
      expect([...atomLabels(frame)]).toEqual([0, 1, 2, 2]);
      expect([...atomLabels(frame, "mol_id")]).toEqual([5, 5, 7, 7]);
      expect([...atomLabels(frame, "type")]).toEqual([0, 1, 0, 2]);
    } finally {
      frame.free();
    }
  });

  for (const high of [2n ** 32n + 4n, 2n ** 53n + 4n]) {
    it(`distinguishes mol_id 4, ${high} and ${high + 1n} even with element present`, () => {
      const frame = new Frame();
      try {
        const atoms = frame.createBlock("atoms");
        atoms.set("element", ["C", "C", "C", "C", "C"]);
        atoms.set("mol_id", toDomainUint([4n, high, 4n, high, high + 1n]));
        const labels = atomLabels(frame, "mol_id");
        expect(labels[0]).toBe(labels[2]);
        expect(labels[1]).toBe(labels[3]);
        expect(new Set(labels).size).toBe(3);
      } finally {
        frame.free();
      }
    });
  }

  it("lists only the available label columns when a choice is missing", () => {
    const frame = new Frame();
    try {
      const atoms = frame.createBlock("atoms");
      atoms.set("x", new Float64Array(2));
      atoms.set("element", ["O", "H"]);
      atoms.set("type", ["OW", "HW"]);
      expect(() => atomLabels(frame, "mol_id")).toThrow(
        /mol_id.*element, type$/,
      );
    } finally {
      frame.free();
    }
  });

  it("reports the chosen column's dtype even when another column works", () => {
    const frame = new Frame();
    try {
      const atoms = frame.createBlock("atoms");
      atoms.set("element", ["O", "H"]);
      atoms.set("phase", new Float64Array([1, 2]));
      expect(() => atomLabels(frame, "phase")).toThrow(/phase.*f64/);
    } finally {
      frame.free();
    }
  });

  it("rejects negative labels before conversion to unsigned integers", () => {
    const frame = new Frame();
    try {
      const atoms = frame.createBlock("atoms");
      atoms.set("group", new Uint32Array([7, 0]));
      expect([...atomLabels(frame, "group")]).toEqual([7, 0]);
      atoms.set("phase", new Int32Array([3, -1]));
      expect(() => atomLabels(frame, "phase")).toThrow(/phase.*negative.*-1/);
    } finally {
      frame.free();
    }
  });
});
