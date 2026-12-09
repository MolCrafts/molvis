import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { toDomainUint } from "@molcrafts/molvis-core";
import { computeBondMIDisplacements } from "../../src/artist";
import { BoundaryModifier } from "../../src/modifiers/BoundaryModifier";
import { ComputeBondsModifier } from "../../src/modifiers/ComputeBondsModifier";
import { CoordinationPolyhedraModifier } from "../../src/modifiers/CoordinationPolyhedraModifier";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import { DrawBondModifier } from "../../src/pipeline/draw_bond";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import { createDefaultContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";
import { NamedSelections } from "../../src/scene/named_selections";

/**
 * Build a frame from explicit per-atom coordinates and element symbols.
 * coords is a flat [x0,y0,z0, x1,y1,z1, ...] array.
 */
function makeFrame(elements: string[], coords: number[]): Frame {
  const n = elements.length;
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const z = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = coords[i * 3];
    y[i] = coords[i * 3 + 1];
    z[i] = coords[i * 3 + 2];
  }
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", x);
  atoms.set("y", y);
  atoms.set("z", z);
  atoms.set("element", elements);
  frame.set("atoms", atoms);
  return frame;
}

/** Collect bond pairs as a normalized Set of "i-j" (i<j) strings. */
function bondSet(frame: Frame): Set<string> {
  const bonds = frame.has("bonds") ? frame.get("bonds") : undefined;
  const out = new Set<string>();
  if (!bonds) return out;
  const i = (bonds.view("atomi") as BigUint64Array)!;
  const j = (bonds.view("atomj") as BigUint64Array)!;
  for (let b = 0; b < bonds.nRows; b++) {
    const lo = Math.min(Number(i[b]), Number(j[b]));
    const hi = Math.max(Number(i[b]), Number(j[b]));
    out.add(`${lo}-${hi}`);
  }
  return out;
}

describe("ComputeBondsModifier", () => {
  // The modifier never reads `context.app`; the seam only has to exist.
  const mockApp = {} as MolecularObject;

  it("does not auto-match; Create bonds is opt-in", () => {
    const bondless = makeFrame(["C", "O"], [0, 0, 0, 1.2, 0, 0]);
    expect(new ComputeBondsModifier().matches(bondless)).toBe(false);
  });

  it("passes through frames with fewer than two atoms", () => {
    const mod = new ComputeBondsModifier();
    const frame = makeFrame(["C"], [0, 0, 0]);
    const result = mod.apply(frame, createDefaultContext(frame, mockApp));
    expect(result).toBe(frame);
  });

  it("distance criterion: bonds pairs within the cutoff only", () => {
    // Three atoms in a line at x = 0, 1.0, 3.0
    const frame = makeFrame(["C", "C", "C"], [0, 0, 0, 1.0, 0, 0, 3.0, 0, 0]);
    const mod = new ComputeBondsModifier();
    mod.criterion = "distance";
    mod.cutoff = 1.5;
    const result = mod.apply(frame, createDefaultContext(frame, mockApp));
    // 0-1 (d=1.0) bonds; 1-2 (d=2.0) and 0-2 (d=3.0) exceed cutoff
    expect(bondSet(result)).toEqual(new Set(["0-1"]));
  });

  it("distance criterion: minDistance rejects near-coincident atoms", () => {
    const frame = makeFrame(["C", "C"], [0, 0, 0, 0.1, 0, 0]);
    const mod = new ComputeBondsModifier();
    mod.criterion = "distance";
    mod.cutoff = 2.0;
    mod.minDistance = 0.4;
    const result = mod.apply(frame, createDefaultContext(frame, mockApp));
    expect(bondSet(result).size).toBe(0);
  });

  it("covalent criterion uses atomic numbers over stale symbol data", () => {
    const frame = makeFrame(["H", "H"], [0, 0, 0, 1.5, 0, 0]);
    frame.get("atoms").set("atomic_number", new BigUint64Array([6n, 6n]));
    const mod = new ComputeBondsModifier();
    mod.criterion = "covalent";
    const result = mod.apply(frame, createDefaultContext(frame, mockApp));
    try {
      expect(bondSet(result)).toEqual(new Set(["0-1"]));
      expect(frame.has("bonds")).toBe(false);
    } finally {
      if (result !== frame) result.free();
      frame.free();
    }
  });

  it("covalent criterion: bonds a C-C pair at typical bond length", () => {
    // C covalent radius 0.77; (0.77+0.77)*1.2 = 1.848 A threshold.
    const frame = makeFrame(["C", "C"], [0, 0, 0, 1.5, 0, 0]);
    const mod = new ComputeBondsModifier();
    mod.criterion = "covalent";
    mod.tolerance = 1.2;
    const result = mod.apply(frame, createDefaultContext(frame, mockApp));
    expect(bondSet(result)).toEqual(new Set(["0-1"]));
  });

  it("covalent criterion: rejects a pair beyond the scaled radii sum", () => {
    // 2.0 A > 1.848 A threshold for C-C at tol 1.2.
    const frame = makeFrame(["C", "C"], [0, 0, 0, 2.0, 0, 0]);
    const mod = new ComputeBondsModifier();
    mod.criterion = "covalent";
    mod.tolerance = 1.2;
    const result = mod.apply(frame, createDefaultContext(frame, mockApp));
    expect(bondSet(result).size).toBe(0);
  });

  it("covalent criterion: tolerance widens the bonding envelope", () => {
    const frame = makeFrame(["C", "C"], [0, 0, 0, 2.0, 0, 0]);
    const mod = new ComputeBondsModifier();
    mod.criterion = "covalent";
    // (0.77+0.77)*1.4 = 2.156 A now exceeds 2.0 A → bonds.
    mod.tolerance = 1.4;
    const result = mod.apply(frame, createDefaultContext(frame, mockApp));
    expect(bondSet(result)).toEqual(new Set(["0-1"]));
  });

  it("replaces any pre-existing bonds block", () => {
    const frame = makeFrame(["C", "C"], [0, 0, 0, 5.0, 0, 0]);
    const stale = new Block();
    stale.set("atomi", toDomainUint([0]));
    stale.set("atomj", toDomainUint([1]));
    frame.set("bonds", stale);

    const mod = new ComputeBondsModifier();
    mod.criterion = "distance";
    mod.cutoff = 1.5;
    const result = mod.apply(frame, createDefaultContext(frame, mockApp));
    // Atoms are 5 A apart — perception finds nothing, stale bond is dropped.
    expect(bondSet(result).size).toBe(0);
  });

  it("covalent criterion without an element column passes through", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([0, 1]));
    atoms.set("y", new Float64Array([0, 0]));
    atoms.set("z", new Float64Array([0, 0]));
    frame.set("atoms", atoms);

    const mod = new ComputeBondsModifier();
    mod.criterion = "covalent";
    const result = mod.apply(frame, createDefaultContext(frame, mockApp));
    expect(result).toBe(frame);
  });

  it("supports LAMMPS-unwrapped xu/yu/zu coordinate columns", () => {
    const frame = new Frame();
    const atoms = new Block();
    atoms.set("xu", new Float64Array([0, 1.0, 3.0]));
    atoms.set("yu", new Float64Array([0, 0, 0]));
    atoms.set("zu", new Float64Array([0, 0, 0]));
    atoms.set("element", ["C", "C", "C"]);
    frame.set("atoms", atoms);

    const mod = new ComputeBondsModifier();
    mod.criterion = "distance";
    mod.cutoff = 1.5;
    const result = mod.apply(frame, createDefaultContext(frame, mockApp));
    // Same geometry as the x/y/z line test: only 0-1 (d=1.0) bonds.
    expect(bondSet(result)).toEqual(new Set(["0-1"]));
  });

  it("hasElementData reflects presence of the element column", () => {
    const withEl = makeFrame(["C", "O"], [0, 0, 0, 1, 0, 0]);
    expect(ComputeBondsModifier.hasElementData(withEl)).toBe(true);

    const noEl = new Frame();
    const atoms = new Block();
    atoms.set("x", new Float64Array([0, 1]));
    atoms.set("y", new Float64Array([0, 0]));
    atoms.set("z", new Float64Array([0, 0]));
    noEl.set("atoms", atoms);
    expect(ComputeBondsModifier.hasElementData(noEl)).toBe(false);
  });
});

/** A cubic periodic cell of `edge` Å on `frame`. */
function withCell(frame: Frame, edge: number): Frame {
  frame.box = new Box(
    Cell.lengths(new Float64Array([edge, edge, edge])),
    new Float64Array([0, 0, 0]),
    [true, true, true],
  );
  return frame;
}

const ZR_O = { a1: "Zr", a2: "O", min: 0, max: 2.4, polyhedra: true };
const LA_O = { a1: "La", a2: "O", min: 0, max: 2.8, polyhedra: true };

describe("ComputeBondsModifier element pairs (VESTA)", () => {
  const mockApp = {} as MolecularObject;

  function pairsModifier(pairs: object[]): ComputeBondsModifier {
    const mod = new ComputeBondsModifier();
    mod.setParams({ criterion: "pairs", pairs });
    return mod;
  }

  it("bonds only the listed element pairs within their windows", () => {
    // Zr–O 2.1 Å (bonds), La–O 2.6 Å (bonds), O–O 1.5 Å (no spec),
    // La–O 3.0 Å (beyond its 2.8 Å window).
    const frame = makeFrame(
      ["Zr", "O", "La", "O", "O"],
      [0, 0, 0, 2.1, 0, 0, 20, 0, 0, 22.6, 0, 0, 22.6, 1.5, 0],
    );
    const mod = pairsModifier([ZR_O, LA_O]);
    const out = mod.apply(frame, createDefaultContext(frame, mockApp));
    expect(bondSet(out)).toEqual(new Set(["0-1", "2-3"]));
  });

  it("is symmetric in A1/A2 and reads lower-case symbols", () => {
    const frame = makeFrame(["O", "Zr"], [0, 0, 0, 2.0, 0, 0]);
    const mod = pairsModifier([{ a1: "zr", a2: "o", max: 2.4 }]);
    const out = mod.apply(frame, createDefaultContext(frame, mockApp));
    expect(bondSet(out)).toEqual(new Set(["0-1"]));
  });

  it("respects a spec's minimum length", () => {
    const frame = makeFrame(["Zr", "O"], [0, 0, 0, 1.0, 0, 0]);
    const mod = pairsModifier([{ ...ZR_O, min: 1.5 }]);
    const out = mod.apply(frame, createDefaultContext(frame, mockApp));
    expect(bondSet(out).size).toBe(0);
  });

  it("finds bonds across the periodic boundary", () => {
    // 0.5 Å and 9.5 Å in a 10 Å cell: 1 Å apart by minimum image.
    const frame = withCell(makeFrame(["Zr", "O"], [0.5, 5, 5, 9.5, 5, 5]), 10);
    const mod = pairsModifier([ZR_O]);
    const out = mod.apply(frame, createDefaultContext(frame, mockApp));
    expect(bondSet(out)).toEqual(new Set(["0-1"]));
  });

  it("keeps the frame's other blocks, metadata and cell", () => {
    const frame = withCell(makeFrame(["Zr", "O"], [1, 1, 1, 3, 1, 1]), 10);
    const extra = new Block();
    extra.set("value", new Float64Array([1, 2, 3]));
    frame.set("residues", extra);
    frame.setMeta("energy", -1.5);
    const mod = pairsModifier([ZR_O]);
    const out = mod.apply(frame, createDefaultContext(frame, mockApp));
    expect(out.has("residues")).toBe(true);
    expect(out.getMeta("energy")).toBe(-1.5);
    expect(out.box).toBeDefined();
  });

  it("publishes coordination polyhedra for polyhedra specs only", () => {
    const frame = withCell(
      makeFrame(
        ["Zr", "O", "O", "O", "O", "O", "O"],
        [0, 0, 0, 2, 0, 0, 8, 0, 0, 0, 2, 0, 0, 8, 0, 0, 0, 2, 0, 0, 8],
      ),
      10,
    );
    const mod = pairsModifier([ZR_O]);
    const context = createDefaultContext(frame, mockApp);
    mod.apply(frame, context);
    const [octahedron] = context.outputs.polyhedra.get(mod.id) ?? [];
    expect(octahedron.triangles.length / 3).toBe(8);

    const plain = pairsModifier([{ ...ZR_O, polyhedra: false }]);
    const plainContext = createDefaultContext(frame, mockApp);
    plain.apply(frame, plainContext);
    expect(plainContext.outputs.polyhedra.size).toBe(0);
  });

  it("takes no polyhedron ligands across a missing or unwrapped cell", () => {
    const coords = [
      0, 0, 0, 2, 0, 0, 8, 0, 0, 0, 2, 0, 0, 8, 0, 0, 0, 2, 0, 0, 8,
    ];
    const elements = ["Zr", "O", "O", "O", "O", "O", "O"];
    const polyhedraOf = (frame: Frame) => {
      const mod = pairsModifier([ZR_O]);
      const context = createDefaultContext(frame, mockApp);
      mod.apply(frame, context);
      return context.outputs.polyhedra.get(mod.id) ?? [];
    };
    // Without a cell only the three O 2 Å away are in reach: one face.
    const [free] = polyhedraOf(makeFrame(elements, coords));
    expect(free.vertices.length / 3).toBe(3);
    expect(free.triangles.length / 3).toBe(1);
    // Unwrapped positions are not in the cell either.
    const unwrapped = new Frame();
    const atoms = new Block();
    ["xu", "yu", "zu"].forEach((name, d) => {
      atoms.set(
        name,
        Float64Array.from(elements, (_, i) => coords[3 * i + d]),
      );
    });
    atoms.set("element", elements);
    unwrapped.set("atoms", atoms);
    const [inCell] = polyhedraOf(withCell(unwrapped, 10));
    expect(inCell.vertices.length / 3).toBe(3);
  });

  it("round-trips its parameters through the project record", () => {
    const mod = pairsModifier([ZR_O, LA_O]);
    mod.minDistance = 0.3;
    const restored = new ComputeBondsModifier();
    expect(
      restored.restoreParams(JSON.parse(JSON.stringify(mod.params()))),
    ).toEqual([]);
    expect(restored.params()).toEqual(mod.params());
    expect(restored.criterion).toBe("pairs");
    expect(restored.pairs).toEqual([ZR_O, LA_O]);
  });

  it("refuses invalid pair specs, naming each, and keeps the current ones", () => {
    const mod = pairsModifier([ZR_O]);
    expect(() =>
      mod.setParams({
        pairs: [
          ZR_O,
          { a1: "Xx", a2: "O", max: 2 },
          { a1: "La", a2: "O", min: 3, max: 2 },
        ],
      }),
    ).toThrow(/pairs\[1\]\.a1: must be an element symbol/);
    expect(() =>
      mod.setParams({ pairs: [{ a1: "La", a2: "O", min: 3, max: 2 }] }),
    ).toThrow(/pairs\[0\]: min \(3 Å\) exceeds max \(2 Å\)/);
    expect(mod.pairs).toEqual([ZR_O]);
  });

  it("keeps unrelated fields when patched", () => {
    const mod = pairsModifier([ZR_O]);
    mod.setParams({ tolerance: 1.4 });
    expect(mod.pairs).toEqual([ZR_O]);
    expect(mod.tolerance).toBe(1.4);
    expect(() => mod.setParams({ criterion: "bogus", cutoff: -1 })).toThrow(
      /criterion.*cutoff/s,
    );
    expect(mod.criterion).toBe("pairs");
    expect(mod.cutoff).toBe(1.8);
  });

  it("brings a Coordination polyhedra companion owned by it", () => {
    const pipeline = new ModifierPipeline();
    const bonds = new ComputeBondsModifier();
    pipeline.addModifier(bonds);
    const companions = pipeline
      .modifiers()
      .filter((m) => m instanceof CoordinationPolyhedraModifier);
    expect(companions).toHaveLength(1);
    expect(companions[0].sourceOwnerId).toBe(bonds.id);
  });

  // Regression: a CIF read without bonds has no Bonds layer, so the bonds
  // `pairs` perceived (Li–O with polyhedra off) never reached the renderer.
  it("brings a Bonds layer that draws pair bonds without polyhedra", async () => {
    const frame = withCell(
      makeFrame(["Li", "O", "Zr", "O"], [1, 1, 1, 3, 1, 1, 6, 6, 6, 8.1, 6, 6]),
      12,
    );
    const pipeline = new ModifierPipeline();
    const source = new MemoryDataSource(frame);
    pipeline.addSource(source);
    pipeline.addModifier(
      pairsModifier([{ a1: "Li", a2: "O", max: 2.4, polyhedra: false }, ZR_O]),
    );

    const layers = pipeline
      .modifiers()
      .filter((m) => m instanceof DrawBondModifier);
    expect(layers).toHaveLength(1);
    expect(layers[0].sourceOwnerId).toBe(source.id);

    const drawn: Frame[] = [];
    const app = {
      artist: {
        drawBonds: async (input: Frame) => {
          drawn.push(input);
        },
        surfaceLayer: () => ({
          dispose: () => {},
          add: () => {},
          setVisible: () => {},
        }),
      },
      services: {
        styleManager: { getAtomStyle: () => ({ color: "#808080" }) },
      },
      selections: new NamedSelections(),
    } as unknown as MolecularObject;
    await pipeline.compute(0, app);

    expect(drawn).toHaveLength(1);
    expect(bondSet(drawn[0])).toEqual(new Set(["0-1", "2-3"]));
  });

  it("reuses the scene's Bonds layer instead of adding a second", () => {
    const pipeline = new ModifierPipeline();
    pipeline.addSource(new MemoryDataSource(makeFrame(["Li"], [0, 0, 0])));
    const existing = new DrawBondModifier();
    existing.enabled = false;
    pipeline.addModifier(existing);
    pipeline.addModifier(pairsModifier([ZR_O]));
    pipeline.addModifier(new ComputeBondsModifier());
    const layers = pipeline
      .modifiers()
      .filter((m) => m instanceof DrawBondModifier);
    expect(layers).toEqual([existing]);
  });
});

describe("ComputeBondsModifier pairs in a thin cell", () => {
  const mockApp = {} as MolecularObject;
  const TI_O = { a1: "Ti", a2: "O", min: 0, max: 2.3, polyhedra: true };

  /** Cubic SrTiO3, one formula unit (a = 3.9 Å). */
  function perovskite(): Frame {
    const h = 3.9 / 2;
    return withCell(
      makeFrame(
        ["Sr", "Ti", "O", "O", "O"],
        [0, 0, 0, h, h, h, h, h, 0, h, 0, h, 0, h, h],
      ),
      3.9,
    );
  }

  function pairsModifier(pairs: object[]): ComputeBondsModifier {
    const mod = new ComputeBondsModifier();
    mod.setParams({ criterion: "pairs", pairs });
    return mod;
  }

  it("bonds the Ti to both images of each O: six bonds", () => {
    const frame = perovskite();
    const out = pairsModifier([TI_O]).apply(
      frame,
      createDefaultContext(frame, mockApp),
    );
    const bonds = out.get("bonds");
    expect(bonds.nRows).toBe(6);
    // Each Ti–O pair twice, through opposite images.
    const images = ["image_a", "image_b", "image_c"].map(
      (name) => bonds.copy(name) as Int32Array,
    );
    const reached = new Set<string>();
    for (let b = 0; b < 6; b++) {
      reached.add([0, 1, 2].map((d) => images[d][b]).join(","));
    }
    expect(reached.size).toBeGreaterThan(1);
  });

  it("draws each Ti–O bond to its own image, 1.95 Å long", () => {
    const frame = perovskite();
    const out = pairsModifier([TI_O]).apply(
      frame,
      createDefaultContext(frame, mockApp),
    );
    const disp = computeBondMIDisplacements(
      out,
      out.get("atoms"),
      out.get("bonds"),
    );
    if (!disp) throw new Error("no displacements");
    const ends = new Set<string>();
    for (let b = 0; b < 6; b++) {
      const v = [disp[3 * b], disp[3 * b + 1], disp[3 * b + 2]];
      expect(Math.hypot(v[0], v[1], v[2])).toBeCloseTo(1.95);
      ends.add(v.map((c) => Math.round(c * 100)).join(","));
    }
    // ±x, ±y, ±z: the octahedron's six directions.
    expect(ends.size).toBe(6);
  });

  it("publishes the Ti octahedron", () => {
    const frame = perovskite();
    const mod = pairsModifier([TI_O]);
    const context = createDefaultContext(frame, mockApp);
    mod.apply(frame, context);
    const [octahedron] = context.outputs.polyhedra.get(mod.id) ?? [];
    expect(octahedron.vertices.length / 3).toBe(6);
  });

  it("bonds a covalent chain through its images, not only pairs specs", () => {
    // Two carbon chains 5 Å apart, one atom per 1.5 Å along c: each atom is
    // bonded to its own image above (1.5 Å ≤ 1.2 × 2 × 0.76 Å), image (0,0,1).
    const frame = makeFrame(["C", "C"], [2, 5, 0.75, 7, 5, 0.75]);
    frame.box = new Box(
      Cell.lengths(new Float64Array([10, 10, 1.5])),
      new Float64Array([0, 0, 0]),
      [true, true, true],
    );
    const mod = new ComputeBondsModifier();
    mod.setParams({ criterion: "covalent" });
    const bonds = mod
      .apply(frame, createDefaultContext(frame, mockApp))
      .get("bonds");
    const column = (name: string) =>
      Array.from(bonds.copy(name) as ArrayLike<number | bigint>, Number);
    expect([column("atomi"), column("atomj")]).toEqual([
      [0, 1],
      [0, 1],
    ]);
    expect(["image_a", "image_b", "image_c"].map(column)).toEqual([
      [0, 0],
      [0, 0],
      [1, 1],
    ]);
  });

  it("keeps one row per pair in a cell wide enough for the minimum image", () => {
    const frame = withCell(makeFrame(["Zr", "O"], [0.5, 5, 5, 9.5, 5, 5]), 10);
    const out = pairsModifier([ZR_O]).apply(
      frame,
      createDefaultContext(frame, mockApp),
    );
    expect(out.get("bonds").nRows).toBe(1);
    expect(out.get("bonds").has("image_a")).toBe(false);
  });
});

describe("ComputeBondsModifier pair patches", () => {
  it("refuses a patch whose pairs is not a list, keeping its specs", () => {
    const mod = new ComputeBondsModifier();
    mod.setParams({ criterion: "pairs", pairs: [ZR_O] });
    expect(() => mod.setParams({ pairs: { a1: "Zr" } })).toThrow(
      /pairs: must be a list/,
    );
    expect(() => mod.setParams({ pairs: "Zr-O" })).toThrow(/must be a list/);
    expect(mod.pairs).toEqual([ZR_O]);
    // A list replaces them, an empty one included.
    mod.setParams({ pairs: [] });
    expect(mod.pairs).toEqual([]);
  });
});

describe("ComputeBondsModifier on a Boundary cluster", () => {
  it("centres polyhedra on the cluster's atoms, not on added ligands", () => {
    // Si–Si in a 4 Å cube: the boundary cluster is the cell's 8 corners;
    // ligands added across its faces are Si too, and must not be centres.
    const frame = withCell(makeFrame(["Si"], [0, 0, 0]), 4);
    frame.setMeta("symops", ["x,y,z"]);
    const shown = new BoundaryModifier().apply(
      frame,
      createDefaultContext(frame, {} as MolecularObject),
    );
    const clusterRows = shown.get("atoms").nRows;
    const mod = new ComputeBondsModifier();
    mod.setParams({
      criterion: "pairs",
      pairs: [{ a1: "Si", a2: "Si", min: 0, max: 4.1, polyhedra: true }],
    });
    const context = createDefaultContext(shown, {} as MolecularObject);
    const out = mod.apply(shown, context);
    expect(out.get("atoms").nRows).toBeGreaterThan(clusterRows);
    const polyhedra = context.outputs.polyhedra.get(mod.id) ?? [];
    expect(polyhedra.length).toBe(clusterRows);
    expect(polyhedra.every((p) => p.center < clusterRows)).toBe(true);
  });
});
