import "../setup_wasm";
import { toDomainUint } from "@molcrafts/molvis-core";
import { ENDPOINTS } from "@molcrafts/molvis-core/keys";
import { Box, Cell, Frame, readWireFrame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import { readGridField } from "../../src/algo/surface/grid_field";
import {
  drawAtomsRepresentation,
  drawBondsRepresentation,
  type RepresentationDrawHost,
} from "../../src/artist/representation_draw";
import { DeleteSelectedModifier } from "../../src/modifiers/DeleteSelectedModifier";
import { filterAtoms } from "../../src/modifiers/filter_atoms";
import { HideHydrogensModifier } from "../../src/modifiers/HideHydrogensModifier";
import { HideSelectionModifier } from "../../src/modifiers/HideSelectionModifier";
import { createDefaultContext, SelectionMask } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";

const topology = { bonds: 2, angles: 3, dihedrals: 4, impropers: 4 };

function structure(): Frame {
  const frame = new Frame();
  const atoms = frame.createBlock("atoms");
  atoms.set("element", ["O", "H", "C", "C", "N"]);
  atoms.set("id", toDomainUint([11, 18, 23, 31, 9007199254740993n]));
  atoms.set("flags", Uint32Array.of(4, 5, 6, 7, 0xffffffff));
  atoms.set("signed", Int32Array.of(-1, 0, 0, 0, 1));
  atoms.set("active", [true, false, true, false, true]);
  atoms.set("pair", Float64Array.of(0, 1, 2, 3, 4, 5, 6, 7, 8, 9), [5, 2]);
  for (const [name, arity] of Object.entries(topology)) {
    const block = frame.createBlock(name);
    const keep = [4, 3, 2, 0];
    for (let i = 0; i < arity; i++) {
      block.set(
        ENDPOINTS[i],
        toDomainUint([i === arity - 1 ? 1 : keep[i], keep[i]]),
      );
    }
    block.set("label", ["removed", "kept"]);
    block.set("type_id", toDomainUint([7, 8]));
  }
  frame.get("bonds").set("bond_type", toDomainUint([1, 4]));
  frame.get("bonds").set("bond_number", toDomainUint([1, 2]));
  frame.createBlock("residues").set("name", ["GLY", "ALA"]);
  const grid = frame.createBlock("grid");
  grid.set("density", Float64Array.of(1, 2, 3, 4, 5, 6, 7, 8));
  grid.setShape([2, 2, 2]);
  frame.box = new Box(
    Cell.lengths(Float64Array.of(10, 11, 12)),
    Float64Array.of(1, 2, 3),
    [true, false, true],
  );
  frame.setMeta("step", 9007199254740993n);
  frame.setMeta("run", { name: "sample" });
  return frame;
}

function expectFrameData(result: Frame, input: Frame): void {
  expect(readGridField(result, "density")).toEqual(
    readGridField(input, "density"),
  );
  expect(result.box?.pbc()).toEqual([true, false, true]);
  expect([...(result.get("residues").copy("name") as string[])]).toEqual([
    "GLY",
    "ALA",
  ]);
  expect(result.getMeta("step")).toBe(9007199254740993n);
  expect(result.getMeta("run")).toEqual({ name: "sample" });
}

it("keeps complex values and row validity from a streamed atom table", () => {
  const input = readWireFrame(
    JSON.stringify({
      blocks: {
        atoms: {
          shape: [3],
          columns: {
            element: { dtype: "string", shape: [3], data: ["C", "H", "N"] },
            psi: {
              dtype: "c64",
              shape: [3],
              data: Array.from(
                new Uint8Array(Float32Array.of(1, 2, 3, 4, 5, 6).buffer),
              ),
            },
            flags: { dtype: "u8", shape: [3], data: [1, 2, 3] },
          },
          validity: { flags: [true, true, false] },
        },
      },
      meta: {},
    }),
    "json",
  );
  const result = new HideHydrogensModifier().apply(
    input,
    createDefaultContext(input, {} as MolecularObject),
  );
  const atoms = result.get("atoms");
  expect(atoms.copy("psi")).toEqual({
    dtype: "c64",
    shape: [2],
    real: Float32Array.of(1, 5),
    imag: Float32Array.of(2, 6),
  });
  expect([...(atoms.copy("element") as string[])]).toEqual(["C", "N"]);
  expect(atoms.validity("flags")).toEqual(Uint8Array.of(1, 0));
});

it("keeps zero-width boolean atom columns alongside populated columns", () => {
  const input = readWireFrame(
    JSON.stringify({
      blocks: {
        atoms: {
          shape: [3],
          columns: {
            element: { dtype: "string", shape: [3], data: ["C", "H", "N"] },
            flags: { dtype: "bool", shape: [3, 0], data: [] },
          },
        },
      },
      meta: {},
    }),
    "json",
  );
  const result = filterAtoms(input, (row) => row !== 1);
  const atoms = result.get("atoms");
  expect(atoms.shape("flags")).toEqual([2, 0]);
  expect(atoms.dtype("flags")).toBe("bool");
  expect(atoms.copy("flags")).toEqual(
    Object.assign([], { shape: [2, 0], dtype: "bool" }),
  );
  expect(atoms.copy("element")).toEqual(
    Object.assign(["C", "N"], { shape: [2], dtype: "string" }),
  );
  expect(input.get("atoms").shape("flags")).toEqual([3, 0]);
});

function withReferenceTargets(lastAtom = 3): Frame {
  const refs = (a: number, b: number) => ({
    dtype: "u64",
    shape: [2],
    data: Array.from(new Uint8Array(toDomainUint([a, b]).buffer)),
  });
  const names = (data: string[]) => ({
    dtype: "string",
    shape: [data.length],
    data,
  });
  return readWireFrame(
    JSON.stringify({
      blocks: {
        atoms: {
          shape: [4],
          columns: { element: names(["H", "C", "N", "O"]) },
        },
        residues: { shape: [3], columns: { name: names(["A", "B", "C"]) } },
        contacts: {
          shape: [2],
          columns: { atomi: refs(0, 1), atomj: refs(1, 2) },
          targets: { atomi: "residues", atomj: "/frame/residues" },
        },
        angles: {
          shape: [2],
          columns: { i: refs(0, 1), j: refs(1, 2), k: refs(2, lastAtom) },
          targets: { i: "atoms", j: "/frame/atoms", k: "atoms" },
        },
      },
      meta: {},
    }),
    "json",
  );
}

it("keeps rows whose declared targets are residues even with endpoint names", () => {
  const input = withReferenceTargets();
  for (const keep of [(row: number) => row !== 0, () => false]) {
    const result = filterAtoms(input, keep);
    const contacts = result.get("contacts");
    expect([...contacts.view("atomi")]).toEqual([0n, 1n]);
    expect([...contacts.view("atomj")]).toEqual([1n, 2n]);
    expect(contacts.target("atomi")).toBe("residues");
    expect(contacts.target("atomj")).toBe("/frame/residues");
  }
});

it("remaps angle columns whose declared targets are atom rows", () => {
  const input = withReferenceTargets();
  const result = filterAtoms(input, (row) => row !== 0);
  const angles = result.get("angles");
  expect([...angles.view("i")]).toEqual([0n]);
  expect([...angles.view("j")]).toEqual([1n]);
  expect([...angles.view("k")]).toEqual([2n]);
  expect([...input.get("angles").view("k")]).toEqual([2n, 3n]);
});

it("rejects invalid angle indices with declared targets", () => {
  const input = withReferenceTargets(4);
  expect(() => filterAtoms(input, (row) => row !== 0)).toThrow(/out of range/);
});

function withResidueAnchor(value: number, valid: boolean): Frame {
  return readWireFrame(
    JSON.stringify({
      blocks: {
        atoms: {
          shape: [3],
          columns: {
            element: { dtype: "string", shape: [3], data: ["H", "C", "O"] },
          },
        },
        residues: {
          shape: [2],
          columns: {
            name: { dtype: "string", shape: [2], data: ["ALA", "GLY"] },
            anchor: {
              dtype: "u64",
              shape: [2],
              data: Array.from(new Uint8Array(toDomainUint([value, 2]).buffer)),
            },
          },
          targets: { anchor: "atoms" },
          validity: { anchor: [valid, true] },
        },
      },
      meta: {},
    }),
    "json",
  );
}

describe("nullable atom references", () => {
  for (const value of [0, 9]) {
    it(`ignores ${value} stored behind a null residue anchor`, () => {
      const input = withResidueAnchor(value, false);
      expect(filterAtoms(input, () => true)).toBe(input);
      const result = filterAtoms(input, (row) => row !== 0);
      const residues = result.get("residues");
      expect([...(residues.copy("name") as string[])]).toEqual(["ALA", "GLY"]);
      expect(residues.validity("anchor")).toEqual(Uint8Array.of(0, 1));
      expect(residues.view("anchor")[1]).toBe(1n);
      expect(input.get("residues").view("anchor")[1]).toBe(2n);
    });
  }

  it("still filters and validates present residue anchors", () => {
    const keep = (row: number) => row !== 0;
    const result = filterAtoms(withResidueAnchor(0, true), keep);
    expect([...(result.get("residues").copy("name") as string[])]).toEqual([
      "GLY",
    ]);
    const invalid = withResidueAnchor(9, true);
    expect(() => filterAtoms(invalid, keep)).toThrow(/out of range/);
    expect(() => filterAtoms(invalid, () => true)).toThrow(/out of range/);
  });
});

for (const Modifier of [
  DeleteSelectedModifier,
  HideSelectionModifier,
  HideHydrogensModifier,
]) {
  describe(Modifier.name, () => {
    it("validates topology even when no atoms match", () => {
      const input = structure();
      input.get("atoms").set("element", ["O", "C", "C", "C", "N"]);
      const ctx = createDefaultContext(input, {} as MolecularObject);
      ctx.currentSelection = SelectionMask.none(5);
      const modifier = new Modifier();
      expect(modifier.apply(input, ctx)).toBe(input);
      input.get("bonds").set("atomj", toDomainUint([1, 5]));
      expect(() => modifier.apply(input, ctx)).toThrow(/out of range/);
    });

    it("keeps the cell, grid, metadata and complete rows with remapped topology", () => {
      const input = structure();
      const ctx = createDefaultContext(input, {} as MolecularObject);
      ctx.currentSelection = SelectionMask.fromIndices(5, [1]);
      const result = new Modifier().apply(input, ctx);
      expectFrameData(result, input);
      const atoms = result.get("atoms");
      for (const key of input.get("atoms").keys())
        expect(atoms.dtype(key)).toBe(input.get("atoms").dtype(key));
      expect([...(atoms.copy("element") as string[])]).toEqual([
        "O",
        "C",
        "C",
        "N",
      ]);
      expect([...atoms.view("id")]).toEqual([11n, 23n, 31n, 9007199254740993n]);
      expect([...atoms.view("flags")]).toEqual([4, 6, 7, 0xffffffff]);
      expect([...atoms.view("signed")]).toEqual([-1, 0, 0, 1]);
      expect([...(atoms.copy("active") as boolean[])]).toEqual([
        true,
        true,
        false,
        true,
      ]);
      expect(atoms.shape("pair")).toEqual([4, 2]);
      expect([...atoms.view("pair")]).toEqual([0, 1, 4, 5, 6, 7, 8, 9]);
      for (const [name, arity] of Object.entries(topology)) {
        const block = result.get(name);
        expect([...(block.copy("label") as string[])]).toEqual(["kept"]);
        expect([...block.view("type_id")]).toEqual([8n]);
        for (let i = 0; i < arity; i++) {
          expect([...block.view(ENDPOINTS[i])]).toEqual([BigInt(3 - i)]);
        }
        expect([...input.get(name).view("atomi")]).toEqual([4n, 4n]);
      }
      expect([...result.get("bonds").view("bond_type")]).toEqual([4n]);
      expect([...result.get("bonds").view("bond_number")]).toEqual([2n]);
      expect([...(input.get("atoms").copy("element") as string[])]).toEqual([
        "O",
        "H",
        "C",
        "C",
        "N",
      ]);
    });

    it("can still draw the empty scene and read its grid", async () => {
      const input = structure();
      input.get("atoms").set("element", Array(5).fill("H"));
      const ctx = createDefaultContext(input, {} as MolecularObject);
      ctx.currentSelection = SelectionMask.all(5);
      const result = new Modifier().apply(input, ctx);
      expectFrameData(result, input);
      for (const name of ["atoms", ...Object.keys(topology)])
        expect(result.has(name) ? result.get(name).nRows : 0).toBe(0);
      const host = {} as RepresentationDrawHost;
      await drawAtomsRepresentation(host, result);
      await drawBondsRepresentation(host, result);
    });

    it("rejects invalid indices even on rows that would be removed", () => {
      const input = structure();
      input.get("impropers").set("atomi", toDomainUint([1, 4]));
      input.get("impropers").set("atoml", toDomainUint([5, 0]));
      const ctx = createDefaultContext(input, {} as MolecularObject);
      ctx.currentSelection = SelectionMask.all(5);
      expect(() => new Modifier().apply(input, ctx)).toThrow(/out of range/);
    });

    it("rejects an out-of-range bond endpoint instead of mapping it to zero", () => {
      const input = structure();
      input.get("bonds").set("atomj", toDomainUint([1, 5]));
      const ctx = createDefaultContext(input, {} as MolecularObject);
      ctx.currentSelection = SelectionMask.fromIndices(5, [1]);
      expect(() => new Modifier().apply(input, ctx)).toThrow(
        /bonds.atomj.*out of range/,
      );
    });
  });
}
