import { toDomainUint } from "@molcrafts/molvis-core";
import { Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import type { Nucleotide } from "../../src/artist/ribbon/nucleic";
import { loadTextTrajectory, readFrames } from "../../src/io/reader";
import { DrawRibbonModifier } from "../../src/pipeline/draw_ribbon";
import { PipelineOutputs } from "../../src/pipeline/outputs";
import { type PipelineContext, SelectionMask } from "../../src/pipeline/types";

/** Minimal `PipelineContext` for unit tests. The merged
 *  `DrawRibbonModifier.apply` invokes `ctx.app.artist.drawRibbon` as
 *  its render side-effect — we stub that out so tests can focus on
 *  the data-transformation contract (the residues block). */
function testContext(): PipelineContext {
  const stubApp = {
    artist: { drawRibbon: () => {} },
  } as unknown as PipelineContext["object"];
  return {
    currentSelection: SelectionMask.all(0),
    postRenderEffects: [],
    outputs: new PipelineOutputs(),
    signal: new AbortController().signal,
    upstreamAt: () => Promise.reject(new Error("no upstream")),
    object: stubApp,
    changeKind: "full",
  };
}

/** Build a frame whose atoms block carries the four PDB residue-identity
 *  columns the BackboneRibbon predicate keys on. */
function pdbShapedFrame(
  positions: { x: number[]; y: number[]; z: number[] },
  cols: {
    name: string[];
    res_name: string[];
    res_id: number[];
    chain: string[];
  },
): Frame {
  const frame = new Frame();
  const n = positions.x.length;
  const atoms = frame.createBlock("atoms");
  atoms.set("x", new Float64Array(positions.x));
  atoms.set("y", new Float64Array(positions.y));
  atoms.set("z", new Float64Array(positions.z));
  atoms.set("name", cols.name);
  atoms.set("res_name", cols.res_name);
  atoms.set("res_id", toDomainUint(cols.res_id));
  atoms.set("chain", cols.chain);
  if (n === 0) throw new Error("test fixture must have at least one atom");
  return frame;
}

/** Plain XYZ-shape frame — element + xyz, no residue columns. */
function xyzShapedFrame(): Frame {
  const frame = new Frame();
  const atoms = frame.createBlock("atoms");
  atoms.set("x", new Float64Array([0]));
  atoms.set("y", new Float64Array([0]));
  atoms.set("z", new Float64Array([0]));
  atoms.set("element", ["C"]);
  return frame;
}

describe("DrawRibbonModifier.matches", () => {
  it("returns false when there is no atoms block", () => {
    const frame = new Frame();
    expect(new DrawRibbonModifier().matches(frame)).toBe(false);
  });

  it("returns false for an atoms block lacking residue columns (XYZ-shape)", () => {
    expect(new DrawRibbonModifier().matches(xyzShapedFrame())).toBe(false);
  });

  it("returns true for an atoms block with name/res_name/res_id/chain", () => {
    const frame = pdbShapedFrame(
      { x: [1, 2, 3, 4], y: [0, 0, 0, 0], z: [0, 0, 0, 0] },
      {
        name: ["N", "CA", "C", "O"],
        res_name: ["ALA", "ALA", "ALA", "ALA"],
        res_id: [1, 1, 1, 1],
        chain: ["A", "A", "A", "A"],
      },
    );
    expect(new DrawRibbonModifier().matches(frame)).toBe(true);
  });

  it("returns false when the atoms block has no res_id", () => {
    const frame = new Frame();
    const atoms = frame.createBlock("atoms");
    atoms.set("x", new Float64Array([0]));
    atoms.set("name", ["CA"]);
    atoms.set("res_name", ["ALA"]);
    atoms.set("chain", ["A"]);
    expect(new DrawRibbonModifier().matches(frame)).toBe(false);
  });
});

describe("DrawRibbonModifier.apply", () => {
  it("writes a residues block with one row per residue with a CA", () => {
    const frame = pdbShapedFrame(
      {
        x: [0, 1, 0, 2, 0, 5, 0, 6, 0, 10, 0, 11],
        y: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        z: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      },
      {
        name: ["N", "CA", "C", "O", "N", "CA", "C", "O", "N", "CA", "C", "O"],
        res_name: [
          "ALA",
          "ALA",
          "ALA",
          "ALA",
          "GLY",
          "GLY",
          "GLY",
          "GLY",
          "VAL",
          "VAL",
          "VAL",
          "VAL",
        ],
        res_id: [1, 1, 1, 1, 2, 2, 2, 2, 1, 1, 1, 1],
        chain: ["A", "A", "A", "A", "A", "A", "A", "A", "B", "B", "B", "B"],
      },
    );
    const ctx = testContext();
    const out = new DrawRibbonModifier().apply(frame, ctx);
    const residues = out.has("residues") ? out.get("residues") : undefined;
    expect(residues).toBeDefined();
    if (!residues) return;
    expect(residues.nRows).toBe(3);

    const chains = residues.copy("chain_id") as string[];
    const seqs = residues.copy("res_seq") as Int32Array;
    const resNames = residues.copy("res_name") as string[];
    const caX = residues.copy("ca_x") as Float64Array;
    const oX = residues.copy("o_x") as Float64Array;
    const ss = residues.copy("ss") as string[];

    expect([...chains]).toEqual(["A", "A", "B"]);
    expect(Array.from(seqs)).toEqual([1, 2, 1]);
    expect([...resNames]).toEqual(["ALA", "GLY", "VAL"]);
    expect(caX[0]).toBe(1);
    expect(caX[1]).toBe(5);
    expect(caX[2]).toBe(10);
    expect(oX[0]).toBe(2);
    expect(oX[1]).toBe(6);
    expect(oX[2]).toBe(11);
    expect([...ss]).toEqual(["coil", "coil", "coil"]);
  });

  it("keeps an insertion-code residue as its own trace point", () => {
    const frame = pdbShapedFrame(
      { x: [0, 1, 4, 5, 8, 9], y: [0, 0, 0, 0, 0, 0], z: [0, 0, 0, 0, 0, 0] },
      {
        name: ["N", "CA", "N", "CA", "N", "CA"],
        res_name: ["SER", "SER", "GLY", "GLY", "ALA", "ALA"],
        res_id: [27, 27, 27, 27, 28, 28],
        chain: ["A", "A", "A", "A", "A", "A"],
      },
    );
    frame.get("atoms").set("icode", ["", "", "A", "A", "", ""]);
    const out = new DrawRibbonModifier().apply(frame, testContext());
    const residues = out.get("residues");
    expect([...(residues.copy("res_name") as string[])]).toEqual([
      "SER",
      "GLY",
      "ALA",
    ]);
    expect(Array.from(residues.copy("ca_x") as Float64Array)).toEqual([
      1, 5, 9,
    ]);
  });

  it("drops residues that lack a CA atom", () => {
    const frame = pdbShapedFrame(
      { x: [0, 1], y: [0, 0], z: [0, 0] },
      {
        name: ["N", "O"],
        res_name: ["ALA", "ALA"],
        res_id: [1, 1],
        chain: ["A", "A"],
      },
    );
    const ctx = testContext();
    const out = new DrawRibbonModifier().apply(frame, ctx);
    expect(out.has("residues")).toBe(false);
  });

  it("encodes a missing O as NaN in o_x/o_y/o_z so the renderer can detect", () => {
    const frame = pdbShapedFrame(
      { x: [0, 1], y: [0, 0], z: [0, 0] },
      {
        name: ["N", "CA"],
        res_name: ["ALA", "ALA"],
        res_id: [1, 1],
        chain: ["A", "A"],
      },
    );
    const ctx = testContext();
    const out = new DrawRibbonModifier().apply(frame, ctx);
    const residues = out.has("residues") ? out.get("residues") : undefined;
    expect(residues).toBeDefined();
    if (!residues) return;
    expect(Number.isNaN((residues.copy("o_x") as Float64Array)[0])).toBe(true);
    expect(Number.isNaN((residues.copy("o_y") as Float64Array)[0])).toBe(true);
    expect(Number.isNaN((residues.copy("o_z") as Float64Array)[0])).toBe(true);
  });

  it("ignores non-backbone atom names (CB, side-chain, hydrogens, …)", () => {
    const frame = pdbShapedFrame(
      { x: [0, 1, 5], y: [0, 0, 0], z: [0, 0, 0] },
      {
        name: ["CA", "CB", "HD1"],
        res_name: ["ALA", "ALA", "ALA"],
        res_id: [1, 1, 1],
        chain: ["A", "A", "A"],
      },
    );
    const ctx = testContext();
    const out = new DrawRibbonModifier().apply(frame, ctx);
    const residues = out.has("residues") ? out.get("residues") : undefined;
    expect(residues).toBeDefined();
    if (!residues) return;
    expect(residues.nRows).toBe(1);
    expect((residues.copy("ca_x") as Float64Array)[0]).toBe(0);
    expect(Number.isNaN((residues.copy("o_x") as Float64Array)[0])).toBe(true);
  });

  it("splits a chain when consecutive CAs cross a periodic boundary", () => {
    // 50 Å cubic box. Three CAs: 0, 4, 34. Pair 1→2 is a normal step
    // (Δx=4 — agrees with minimum-image). Pair 2→3 has Δx=30 > 25
    // (half cell), so the minimum-image displacement is -20 (going
    // the other way around) — disagrees with raw → PBC jump → split.
    const frame = pdbShapedFrame(
      { x: [0, 4, 34], y: [0, 0, 0], z: [0, 0, 0] },
      {
        name: ["CA", "CA", "CA"],
        res_name: ["ALA", "GLY", "VAL"],
        res_id: [1, 2, 3],
        chain: ["A", "A", "A"],
      },
    );
    frame.box = new Box(
      Cell.lengths(new Float64Array([50, 50, 50])),
      new Float64Array(3),
      [true, true, true],
    );
    const ctx = testContext();
    const out = new DrawRibbonModifier().apply(frame, ctx);
    const residues = out.has("residues") ? out.get("residues") : undefined;
    expect(residues).toBeDefined();
    if (!residues) return;
    const chains = residues.copy("chain_id") as string[];
    expect([...chains]).toEqual(["A", "A", "A__brk1"]);
  });

  it("does not break a chain when raw == minimum-image (everything fits)", () => {
    // 50 Å box, four CAs at normal 3.8 Å spacing. None of the
    // displacements approach half-cell, so the minimum-image
    // convention returns the trivial vector for every pair → no split.
    const frame = pdbShapedFrame(
      { x: [0, 3.8, 7.6, 11.4], y: [0, 0, 0, 0], z: [0, 0, 0, 0] },
      {
        name: ["CA", "CA", "CA", "CA"],
        res_name: ["ALA", "GLY", "VAL", "LEU"],
        res_id: [1, 2, 3, 4],
        chain: ["A", "A", "A", "A"],
      },
    );
    frame.box = new Box(
      Cell.lengths(new Float64Array([50, 50, 50])),
      new Float64Array(3),
      [true, true, true],
    );
    const ctx = testContext();
    const out = new DrawRibbonModifier().apply(frame, ctx);
    const residues = out.has("residues") ? out.get("residues") : undefined;
    expect(residues).toBeDefined();
    if (!residues) return;
    const chains = residues.copy("chain_id") as string[];
    expect(chains.every((c) => c === "A")).toBe(true);
  });

  it("splits a chain at a large CA–CA gap even without a simbox", () => {
    // Without a box the PBC check is skipped, but a 30 Å step between
    // consecutive CAs is still a chain break (real peptide bonds put
    // CA[i+1] within ~3.8 Å). The gap detector must catch this so the
    // ribbon doesn't fit a smooth spline across a missing-residue
    // region.
    const frame = pdbShapedFrame(
      { x: [0, 4, 34], y: [0, 0, 0], z: [0, 0, 0] },
      {
        name: ["CA", "CA", "CA"],
        res_name: ["ALA", "GLY", "VAL"],
        res_id: [1, 2, 3],
        chain: ["A", "A", "A"],
      },
    );
    const ctx = testContext();
    const out = new DrawRibbonModifier().apply(frame, ctx);
    const residues = out.has("residues") ? out.get("residues") : undefined;
    expect(residues).toBeDefined();
    if (!residues) return;
    const chains = residues.copy("chain_id") as string[];
    expect([...chains]).toEqual(["A", "A", "A__brk1"]);
  });

  it("keeps generated pieces distinct from literal mmCIF chain IDs", () => {
    const chains = ["A", "A", "A", "A", "A__brk1", "A__brk1"];
    const frame = pdbShapedFrame(
      {
        x: [0, 4, 34, 38, 0, 4],
        y: [0, 0, 0, 0, 8, 8],
        z: [0, 0, 0, 0, 0, 0],
      },
      {
        name: chains.map(() => "CA"),
        res_name: chains.map(() => "ALA"),
        res_id: [1, 2, 6, 7, 1, 2],
        chain: chains,
      },
    );
    try {
      const out = new DrawRibbonModifier().apply(frame, testContext());
      const residues = out.get("residues");
      const sourceIds = residues.copy("source_chain_id") as string[];
      const pieceIds = residues.copy("chain_id") as string[];
      expect([...sourceIds]).toEqual(chains);
      expect([...pieceIds]).toEqual([
        "A",
        "A",
        "A__brk2",
        "A__brk2",
        "A__brk1",
        "A__brk1",
      ]);
    } finally {
      frame.free();
    }
  });

  it("reserves literal chain IDs when naming split ribbon segments", () => {
    const frame = pdbShapedFrame(
      { x: [0, 20, 0, 20], y: [0, 0, 9, 9], z: [0, 0, 0, 0] },
      {
        name: ["CA", "CA", "CA", "CA"],
        res_name: ["ALA", "GLY", "ALA", "GLY"],
        res_id: [1, 2, 1, 2],
        chain: ["A", "A", "A__brk1", "A__brk1"],
      },
    );
    try {
      new DrawRibbonModifier().apply(frame, testContext());
      const chains = frame.get("residues").copy("chain_id") as string[];
      expect([...chains]).toEqual(["A", "A__brk2", "A__brk1", "A__brk1__brk1"]);
    } finally {
      frame.free();
    }
  });

  it("does not split at normal peptide-bond CA–CA spacing without a simbox", () => {
    // 3.8 Å CA spacing — a real peptide bond — must never break the
    // chain. Guards against an over-aggressive gap threshold that
    // would slice every coil into singletons.
    const frame = pdbShapedFrame(
      { x: [0, 3.8, 7.6, 11.4], y: [0, 0, 0, 0], z: [0, 0, 0, 0] },
      {
        name: ["CA", "CA", "CA", "CA"],
        res_name: ["ALA", "GLY", "VAL", "LEU"],
        res_id: [1, 2, 3, 4],
        chain: ["A", "A", "A", "A"],
      },
    );
    const ctx = testContext();
    const out = new DrawRibbonModifier().apply(frame, ctx);
    const residues = out.has("residues") ? out.get("residues") : undefined;
    expect(residues).toBeDefined();
    if (!residues) return;
    const chains = residues.copy("chain_id") as string[];
    expect(chains.every((c) => c === "A")).toBe(true);
  });
});

/** `count` nucleotides 6 Å apart along x, as `[name, dx, dy]` atoms each. */
function strandFrame(count: number, resName: string): Frame {
  const residue: [string, number, number][] = [
    ["C1'", 0, 1],
    ["C4'", 0, 0],
    ["N1", 0, 2],
    ["C2", 1, 3],
    ["N3", 1, 4],
    ["C4", 0, 5],
    ["C5", -1, 4],
    ["C6", -1, 3],
  ];
  const atoms = Array.from({ length: count }, (_, r) =>
    residue.map(([name, dx, dy]) => ({ name, x: 6 * r + dx, y: dy, r })),
  ).flat();
  return pdbShapedFrame(
    {
      x: atoms.map((a) => a.x),
      y: atoms.map((a) => a.y),
      z: atoms.map(() => 0),
    },
    {
      name: atoms.map((a) => a.name),
      res_name: atoms.map(() => resName),
      res_id: atoms.map((a) => a.r + 1),
      chain: atoms.map(() => "B"),
    },
  );
}

describe("DrawRibbonModifier on nucleic acids", () => {
  it("draws a strand of modified bases, and no protein residues", () => {
    const frame = strandFrame(3, "PSU");
    const modifier = new DrawRibbonModifier();
    expect(modifier.matches(frame)).toBe(true);
    let drawn: Nucleotide[][] = [];
    const ctx = testContext();
    const object = {
      artist: {
        drawRibbon: (_f: Frame, _s: unknown, strands: Nucleotide[][]) => {
          drawn = strands;
        },
      },
    } as unknown as PipelineContext["object"];
    const out = modifier.apply(frame, { ...ctx, object });
    expect(out.has("residues")).toBe(false);
    expect(drawn.map((s) => s.map((n) => n.resSeq))).toEqual([[1, 2, 3]]);
    expect(drawn[0][1].trace).toEqual({ x: 6, y: 0, z: 0 });
  });
});

const HEADER = [
  "HELIX    1   1 ALA A    1  ALA A    2  1                                   2",
  "SHEET    1   A 1 ALA A   4  ALA A   5  0",
];

/** Five CA atoms on a line: geometry alone calls every one a coil. */
function straightTrace(): string[] {
  return [1, 2, 3, 4, 5].map(
    (r) =>
      `ATOM  ${String(r).padStart(5)}  CA  ALA A${String(r).padStart(4)}    ${(3.8 * r).toFixed(3).padStart(8)}   0.000   0.000  1.00  0.00           C`,
  );
}

function cartoonOf(frame: Frame): string[] {
  const out = new DrawRibbonModifier().apply(frame, testContext());
  return [...(out.get("residues").copy("ss") as string[])];
}

describe("DrawRibbonModifier takes the file's secondary structure", () => {
  const stated = ["helix", "helix", "coil", "sheet", "sheet"];

  it("from a PDB's HELIX and SHEET, in every model", () => {
    const models = [1, 2].flatMap((m) => [
      `MODEL     ${String(m).padStart(4)}`,
      ...straightTrace(),
      "ENDMDL",
    ]);
    const text = [...HEADER, ...models, "END", ""].join("\n");
    const { trajectory, dispose } = loadTextTrajectory(text, "nmr.pdb");
    try {
      expect(trajectory.length).toBe(2);
      for (const i of [0, 1]) {
        const frame = trajectory.get(i);
        if (!frame) throw new Error(`no frame ${i}`);
        expect(cartoonOf(frame)).toEqual(stated);
      }
    } finally {
      dispose();
    }
  });

  it("and computes it for a file that states none beside one that does", () => {
    const read = (lines: string[]) =>
      readFrames([...lines, "END", ""].join("\n"), "x.pdb")[0];
    const withRecords = read([...HEADER, ...straightTrace()]);
    const without = read(
      straightTrace().map((l) => l.replace("ALA A", "ALA B")),
    );
    expect(cartoonOf(Frame.concat([withRecords, without]))).toEqual([
      ...stated,
      ...Array(5).fill("coil"),
    ]);
  });
});

describe("DrawRibbonModifier product name and SS colors", () => {
  it("is named Cartoon", () => {
    expect(DrawRibbonModifier.NAME).toBe("Cartoon");
    expect(new DrawRibbonModifier().name).toBe("Cartoon");
  });

  it("defaults SS colors to PyMOL-like hex and accepts a new helix color", () => {
    const mod = new DrawRibbonModifier();
    expect([...mod.helixColor]).toEqual([229 / 255, 83 / 255, 61 / 255]);
    expect([...mod.sheetColor]).toEqual([240 / 255, 196 / 255, 25 / 255]);
    expect([...mod.coilColor]).toEqual([125 / 255, 206 / 255, 122 / 255]);
    mod.setHelixColor("#112233");
    expect([...mod.helixColor]).toEqual([0x11 / 255, 0x22 / 255, 0x33 / 255]);
  });

  it("accepts display RGB and rejects bad hex", () => {
    const mod = new DrawRibbonModifier();
    mod.setSheetColor([0, 1, 0]);
    expect([...mod.sheetColor]).toEqual([0, 1, 0]);
    expect(() => mod.setHelixColor("not-a-color")).toThrow(/not-a-color/);
  });
});
