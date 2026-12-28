import { describe, expect, it } from "@rstest/core";
import {
  type Nucleotide,
  nucleicStrands,
  nucleotideOf,
  type Point,
} from "../../../src/artist/ribbon/nucleic";
import { buildBaseGeometry } from "../../../src/artist/ribbon/nucleic_geometry";

const RESIDUE = { chainId: "A", resSeq: 7, resName: "X" };

function read(atoms: Record<string, Point>): Nucleotide | undefined {
  const names = Object.keys(atoms);
  return nucleotideOf(RESIDUE, names, (k) => atoms[names[k]]);
}

/** A regular ring of `names` about `(cx, cy)` in the plane z = 0. */
function ring(names: string[], cx: number, cy: number): Record<string, Point> {
  return Object.fromEntries(
    names.map((name, i) => {
      const a = (2 * Math.PI * i) / names.length;
      return [
        name,
        { x: cx + 1.4 * Math.cos(a), y: cy + 1.4 * Math.sin(a), z: 0 },
      ];
    }),
  );
}

const SIX = ring(["N1", "C2", "N3", "C4", "C5", "C6"], 0, 0);
const at = (x: number, y = 0, z = 0): Point => ({ x, y, z });

describe("nucleotideOf", () => {
  it("joins the base at the ring atom its sugar bonds to", () => {
    const pyrimidine = read({ ...SIX, "C1'": at(2.9), "C4'": at(5) });
    expect(pyrimidine?.rings.length).toBe(1);
    expect(pyrimidine?.attach).toEqual(SIX.N1);

    // Pseudouridine: the same ring, joined through C5.
    const c5 = SIX.C5;
    const psu = read({
      ...SIX,
      "C1'": at(2 * c5.x, 2 * c5.y),
      "C4'": at(3 * c5.x, 3 * c5.y),
    });
    expect(psu?.attach).toEqual(c5);
  });

  it("gives a purine both rings and joins it at N9", () => {
    const purine = read({
      ...SIX,
      N7: at(-2, 1),
      C8: at(-3, 0),
      N9: at(-2, -1),
      "C1*": at(-3, -2),
      "C4*": at(-5, -2),
    });
    expect(purine?.rings.map((r) => r.length)).toEqual([6, 5]);
    expect(purine?.attach).toEqual(at(-2, -1));
    expect(purine?.trace).toEqual(at(-5, -2));
  });

  it("is undefined for an amino acid and for a sugar without a trace atom", () => {
    expect(read({ N: at(0), CA: at(1), C: at(2), O: at(3) })).toBeUndefined();
    expect(read({ "C1'": at(0) })).toBeUndefined();
  });

  it("falls back along the backbone and drops an incomplete ring", () => {
    const { C6: _, ...open } = SIX;
    const partial = read({ ...open, "C1'": at(2.9), P: at(9) });
    expect(partial?.trace).toEqual(at(9));
    expect(partial?.rings).toEqual([]);
    expect(partial?.attach).toBeUndefined();
  });
});

describe("nucleicStrands", () => {
  const nucleotide = (chainId: string, resSeq: number, x: number) => ({
    chainId,
    resSeq,
    resName: "DA",
    trace: at(x),
    rings: [],
    attach: undefined,
  });

  it("splits at a chain change and at a gap, and drops a lone nucleotide", () => {
    const strands = nucleicStrands([
      nucleotide("A", 1, 0),
      nucleotide("A", 2, 6),
      nucleotide("A", 4, 17.5),
      nucleotide("A", 5, 23.5),
      nucleotide("B", 1, 24),
      nucleotide("B", 2, 30),
      nucleotide("C", 1, 31),
    ]);
    expect(strands.map((s) => s.map((n) => `${n.chainId}${n.resSeq}`))).toEqual(
      [
        ["A1", "A2"],
        ["A4", "A5"],
        ["B1", "B2"],
      ],
    );
  });
});

describe("buildBaseGeometry", () => {
  const base = read({ ...SIX, "C1'": at(2.9), "C4'": at(5) }) as Nucleotide;
  const bare = { ...base, rings: [], attach: undefined };
  const red = [1, 0, 0] as const;
  const blue = [0, 0, 1] as const;

  /** Signed volume and, per triangle, whether its normals face its winding. */
  function solid(mesh: ReturnType<typeof buildBaseGeometry>) {
    const v = (i: number, from: Float32Array) =>
      [0, 1, 2].map((k) => from[3 * i + k]);
    let volume = 0;
    let facing = true;
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const [i, j, k] = mesh.indices.slice(t, t + 3);
      const [a, b, c] = [i, j, k].map((n) => v(n, mesh.positions));
      const u = b.map((q, n) => q - a[n]);
      const w = c.map((q, n) => q - a[n]);
      const area = [
        u[1] * w[2] - u[2] * w[1],
        u[2] * w[0] - u[0] * w[2],
        u[0] * w[1] - u[1] * w[0],
      ];
      volume += (area[0] * a[0] + area[1] * a[1] + area[2] * a[2]) / 6;
      const normal = v(i, mesh.normals);
      facing &&= area.reduce((s, q, n) => s + q * normal[n], 0) > 0;
    }
    return { volume, facing };
  }

  it("encloses the slab's volume, every face lit from outside", () => {
    const slab = buildBaseGeometry([{ ...base, attach: undefined }], [red], 1);
    const { volume, facing } = solid(slab);
    const hexagon = 1.5 * Math.sqrt(3) * 1.4 ** 2;
    expect(volume).toBeCloseTo(hexagon * 0.36, 4);
    expect(facing).toBe(true);
  });

  it("encloses the stick from the strand to the base", () => {
    const { volume, facing } = solid(
      buildBaseGeometry([{ ...base, rings: [] }], [red], 2),
    );
    const octagon = 2 * Math.sqrt(2) * 0.3 ** 2;
    expect(volume).toBeCloseTo(octagon * (5 - 1.4), 4);
    expect(facing).toBe(true);
  });

  it("maps every triangle to its nucleotide and that one's color", () => {
    const mesh = buildBaseGeometry([base, bare, base], [red, red, blue], 1);
    const triangles = mesh.indices.length / 3;
    expect(mesh.residueOfTriangle.length).toBe(triangles);
    expect([...new Set(mesh.residueOfTriangle)]).toEqual([0, 2]);
    mesh.residueOfTriangle.forEach((residue, t) => {
      const vertex = mesh.indices[3 * t];
      expect(mesh.colors[4 * vertex + 2]).toBe(residue === 2 ? 1 : 0);
    });
  });
});
