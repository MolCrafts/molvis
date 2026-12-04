import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { BondPairSpec } from "../../src/algo/bond_pairs";
import {
  buildPolyhedron,
  findCoordinationPolyhedra,
  polyhedraEdgeMesh,
  polyhedraFaceMesh,
} from "../../src/algo/coord_polyhedra";

const ZR_O: BondPairSpec = {
  a1: "Zr",
  a2: "O",
  min: 0,
  max: 2.4,
  polyhedra: true,
};

function frameOf(
  atoms: Array<[string, number, number, number]>,
  cellEdge?: number,
): Frame {
  const frame = new Frame();
  const block = new Block();
  block.set(
    "element",
    atoms.map((a) => a[0]),
  );
  block.set("x", Float64Array.from(atoms.map((a) => a[1])));
  block.set("y", Float64Array.from(atoms.map((a) => a[2])));
  block.set("z", Float64Array.from(atoms.map((a) => a[3])));
  frame.set("atoms", block);
  if (cellEdge !== undefined) {
    frame.box = new Box(
      Cell.lengths(new Float64Array([cellEdge, cellEdge, cellEdge])),
      new Float64Array([0, 0, 0]),
      [true, true, true],
    );
  }
  return frame;
}

/**
 * A Zr on the corner of a 10 Å cubic cell with its six O at ±2 Å along the
 * axes: three sit next to it, three wrap to the far faces of the cell.
 */
function cornerOctahedron(cellEdge?: number): Frame {
  return frameOf(
    [
      ["Zr", 0, 0, 0],
      ["O", 2, 0, 0],
      ["O", 8, 0, 0],
      ["O", 0, 2, 0],
      ["O", 0, 8, 0],
      ["O", 0, 0, 2],
      ["O", 0, 0, 8],
    ],
    cellEdge,
  );
}

function vertexList(vertices: Float64Array): number[][] {
  const out: number[][] = [];
  for (let k = 0; k < vertices.length; k += 3) {
    out.push([vertices[k], vertices[k + 1], vertices[k + 2]]);
  }
  return out;
}

describe("findCoordinationPolyhedra", () => {
  it("builds a whole octahedron around a centre on the cell corner", () => {
    const polyhedra = findCoordinationPolyhedra(cornerOctahedron(10), [ZR_O]);

    expect(polyhedra).toHaveLength(1);
    const [octahedron] = polyhedra;
    expect(octahedron.center).toBe(0);
    expect(octahedron.element).toBe("Zr");
    expect(octahedron.triangles.length / 3).toBe(8);
    expect(octahedron.edges.length / 2).toBe(12);
    // Ligands across the cell come back by minimum image: every vertex is
    // 2 Å from the centre, none 8 Å away.
    const vertices = vertexList(octahedron.vertices);
    expect(vertices).toHaveLength(6);
    for (const v of vertices) {
      expect(Math.hypot(v[0], v[1], v[2])).toBeCloseTo(2, 6);
    }
    expect(vertices).toContainEqual([-2, 0, 0]);
  });

  it("takes no ligands across a missing cell", () => {
    const polyhedra = findCoordinationPolyhedra(cornerOctahedron(), [ZR_O]);
    // Only the three O within 2.4 Å in free space: a triangle, not an octahedron.
    expect(polyhedra).toHaveLength(1);
    expect(polyhedra[0].vertices.length / 3).toBe(3);
  });

  it("draws nothing without a polyhedra spec, or for the wrong centre", () => {
    const frame = cornerOctahedron(10);
    expect(
      findCoordinationPolyhedra(frame, [{ ...ZR_O, polyhedra: false }]),
    ).toEqual([]);
    // O as centre with Zr ligands: each O has one Zr, too few for a face.
    expect(
      findCoordinationPolyhedra(frame, [{ ...ZR_O, a1: "O", a2: "Zr" }]),
    ).toEqual([]);
  });

  it("honours the spec's distance window", () => {
    const frame = cornerOctahedron(10);
    expect(
      findCoordinationPolyhedra(frame, [{ ...ZR_O, min: 2.1, max: 2.4 }]),
    ).toEqual([]);
  });
});

describe("buildPolyhedron", () => {
  it("outlines a cube's square faces without their diagonals", () => {
    const corners: number[] = [];
    for (const x of [-1, 1])
      for (const y of [-1, 1]) for (const z of [-1, 1]) corners.push(x, y, z);
    const cube = buildPolyhedron(0, "Cs", Float64Array.from(corners));
    expect(cube?.triangles.length).toBe(12 * 3);
    expect(cube?.edges.length).toBe(12 * 2);
  });

  it("draws a square-planar site as a flat square", () => {
    const square = buildPolyhedron(
      0,
      "Cu",
      Float64Array.from([2, 0, 0, 0, 2, 0, -2, 0, 0, 0, -2, 0]),
    );
    expect(square?.triangles.length).toBe(2 * 3);
    expect(square?.edges.length).toBe(4 * 2);
  });

  it("refuses fewer than three or collinear ligands", () => {
    expect(
      buildPolyhedron(0, "C", Float64Array.from([1, 0, 0, -1, 0, 0])),
    ).toBe(null);
    expect(
      buildPolyhedron(0, "C", Float64Array.from([1, 0, 0, 2, 0, 0, 3, 0, 0])),
    ).toBe(null);
  });
});

describe("polyhedra meshes", () => {
  it("turns an octahedron into 8 flat faces and 12 edge tubes", () => {
    const [octahedron] = findCoordinationPolyhedra(cornerOctahedron(10), [
      ZR_O,
    ]);
    const faces = polyhedraFaceMesh([octahedron]);
    expect(faces.indices.length).toBe(8 * 3);
    const edges = polyhedraEdgeMesh([octahedron], 0.02);
    // Each edge is a six-sided prism: 12 triangles.
    expect(edges.indices.length).toBe(12 * 12 * 3);
  });
});

/** Cubic SrTiO3, one formula unit (a = 3.9 Å): Sr corner, Ti centre, O faces. */
function perovskite(): Frame {
  const h = 3.9 / 2;
  return frameOf(
    [
      ["Sr", 0, 0, 0],
      ["Ti", h, h, h],
      ["O", h, h, 0],
      ["O", h, 0, h],
      ["O", 0, h, h],
    ],
    3.9,
  );
}

describe("polyhedra in a cell thinner than twice the window", () => {
  it("takes both images of each O around the Ti: an octahedron", () => {
    const tiO: BondPairSpec = {
      a1: "Ti",
      a2: "O",
      min: 0,
      max: 2.3,
      polyhedra: true,
    };
    const polyhedra = findCoordinationPolyhedra(perovskite(), [tiO]);
    expect(polyhedra).toHaveLength(1);
    const [octahedron] = polyhedra;
    expect(octahedron.center).toBe(1);
    const vertices = vertexList(octahedron.vertices);
    expect(vertices).toHaveLength(6);
    for (const v of vertices) {
      const d = Math.hypot(v[0] - 1.95, v[1] - 1.95, v[2] - 1.95);
      expect(d).toBeCloseTo(1.95);
    }
    expect(octahedron.triangles.length / 3).toBe(8);
  });

  it("takes an atom's own images as ligands (Sr–Sr: six at a)", () => {
    const srSr: BondPairSpec = {
      a1: "Sr",
      a2: "Sr",
      min: 0,
      max: 4,
      polyhedra: true,
    };
    const [octahedron] = findCoordinationPolyhedra(perovskite(), [srSr]);
    expect(vertexList(octahedron.vertices)).toHaveLength(6);
  });
});

describe("polyhedron centres", () => {
  it("never centres a polyhedron on a row past centreRows", () => {
    // Si–Si: rows 4 and 5 are ligand copies (added outside a boundary);
    // row 4 is itself a Si with three Si partners (rows 1, 2 and 5).
    const frame = frameOf([
      ["Si", 0, 0, 0],
      ["Si", 2, 0, 0],
      ["Si", 0, 2, 0],
      ["Si", 0, 0, 2],
      ["Si", 2, 2, 0],
      ["Si", 2, 2, 2],
    ]);
    const siSi: BondPairSpec = {
      a1: "Si",
      a2: "Si",
      min: 0,
      max: 2.1,
      polyhedra: true,
    };
    const all = findCoordinationPolyhedra(frame, [siSi]);
    expect(all.map((p) => p.center)).toEqual([0, 4]);
    const original = findCoordinationPolyhedra(frame, [siSi], 4);
    expect(original.every((p) => p.center < 4)).toBe(true);
    expect(original.map((p) => p.center)).toEqual([0]);
  });
});
