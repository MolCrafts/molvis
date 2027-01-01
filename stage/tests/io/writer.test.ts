/**
 * Writer round-trip tests: every molrs writer exposed through molvis.
 *
 * Loads a small inline fixture, writes it back via `writeFrame`, re-reads the
 * payload, and checks coordinates survive — exercising the molrs writers
 * (text `write*Str` + binary `write*Bytes`) and the bidirectional
 * nm<->angstrom scaling for the GROMACS formats. Parser/writer correctness on
 * the full fixture set is covered Rust-side; this guards the TS boundary.
 */

import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import { AtomSource, BondSource } from "../../src/entity_source";
import { lammpsCellFromBox } from "../../src/io/box_lammps";
import {
  loadBinaryTrajectory,
  loadTextTrajectory,
  readFrames,
} from "../../src/io/reader";
import {
  exportFrame,
  writableFormats,
  writeFrame,
  writeTrajectory,
} from "../../src/io/writer";
import type { SceneIndex } from "../../src/scene_index";
import { Trajectory } from "../../src/system/trajectory";
import "../setup_wasm";

const WATER_GRO = `Water box
    3
    1WAT     OW    1   0.000   0.000   0.000
    1WAT    HW1    2   0.100   0.000   0.000
    1WAT    HW2    3   0.000   0.100   0.000
   2.00000   2.00000   2.00000
`;

/** Load src → write `format` → re-read → return atoms.x of the re-read frame. */
function roundTripX(
  src: string,
  srcName: string,
  format: string,
  ext: string,
  binary: boolean,
): { x: Float64Array | undefined; nAtoms: number; nBonds: number } {
  const a = loadTextTrajectory(src, srcName);
  try {
    const frame = a.trajectory.get(0);
    if (!frame) throw new Error("no source frame");
    const payload = writeFrame(frame, { format, filename: `out.${ext}` });
    const b = binary
      ? loadBinaryTrajectory(payload.content as Uint8Array, `out.${ext}`)
      : loadTextTrajectory(payload.content as string, `out.${ext}`);
    try {
      const frame = b.trajectory.get(0);
      if (!frame) throw new Error("no round-tripped frame");
      const atoms = frame.get("atoms");
      return {
        x: atoms.copy("x") as Float64Array,
        nAtoms: atoms.nRows,
        nBonds: frame.has("bonds") ? frame.get("bonds").nRows : 0,
      };
    } finally {
      b.dispose();
    }
  } finally {
    a.dispose();
  }
}

describe("writer registry", () => {
  it("writableFormats covers every molrs writer and excludes read-only formats", () => {
    const w = writableFormats();
    for (const f of [
      "pdb",
      "xyz",
      "cif",
      "xsf",
      "cube",
      "gro",
      "mol2",
      "poscar",
      "lammps",
      "lammps-dump",
      "dcd",
      "trr",
      "xtc",
    ]) {
      expect(w).toContain(f);
    }
    // molrs has no SDF or CHGCAR writer.
    expect(w).not.toContain("sdf");
    expect(w).not.toContain("chgcar");
  });
});

// Binary writers + multi-format emit. Text round-trips live with the
// format reader that owns the bytes.

describe("text writer multi-format emit", () => {
  it("does not invent species from GRO atom names", () => {
    const source = loadTextTrajectory(WATER_GRO, "in.gro");
    try {
      const frame = source.trajectory.get(0);
      if (!frame) throw new Error("missing GRO frame");
      expect(() => writeFrame(frame, { format: "xyz" })).toThrow(/element/);
    } finally {
      source.dispose();
    }
  });

  it("exports canonical species without changing the source symbols", () => {
    const frame = new Frame();
    try {
      const atoms = frame.createBlock("atoms");
      atoms.set("atomic_number", new BigUint64Array([8n]));
      atoms.set("element", ["C"]);
      atoms.set("x", new Float64Array([0]));
      atoms.set("y", new Float64Array([0]));
      atoms.set("z", new Float64Array([0]));
      const payload = writeFrame(frame, { format: "xyz" });
      expect(payload.content).toMatch(/O\s+0/);
      expect((frame.get("atoms").copy("element") as string[])[0]).toBe("C");
    } finally {
      frame.free();
    }
  });

  it("can emit XYZ, PDB and CIF for the same frame", () => {
    for (const [format, ext] of [
      ["xyz", "xyz"],
      ["pdb", "pdb"],
      ["cif", "cif"],
    ] as const) {
      const { nAtoms } = roundTripX(
        "3\nwater\nO 0 0 0\nH 1 0 0\nH 0 1 0\n",
        "in.xyz",
        format,
        ext,
        false,
      );
      expect(nAtoms).toBe(3);
    }
  });
});

const TWO_STEPS = `ITEM: TIMESTEP
25
ITEM: NUMBER OF ATOMS
2
ITEM: BOX BOUNDS pp pp pp
-1 9
0 10
0 12
ITEM: ATOMS id type element x y z
1 1 C 0.25 2 3
2 2 H 1.25 2 3
ITEM: TIMESTEP
50
ITEM: NUMBER OF ATOMS
2
ITEM: BOX BOUNDS xy xz yz pp pp pp
-2 11 1
0 11 0
0 13 0
ITEM: ATOMS id type element x y z
1 1 C 2 3 4
2 2 H 3 3 4
`;

describe("writeTrajectory", () => {
  it.each(["xyz", "lammps-dump"])(
    "exports coordinates despite blank PDB fields in %s",
    async (format) => {
      const trajectory = new Trajectory(
        ["1.250", "2.500"].flatMap((x) =>
          readFrames(
            `CRYST1   10.000   10.000   10.000  90.00  90.00  90.00 P 1           1
ATOM      1  O   HOH A   1       ${x}   2.000   3.000  1.00 20.00           O
END
`,
            "water.pdb",
          ),
        ),
      );
      try {
        const payload = await writeTrajectory(trajectory, { format });
        const out = loadTextTrajectory(payload.content, payload.suggestedName);
        try {
          expect(out.trajectory.length).toBe(2);
          for (const i of [0, 1]) {
            const frame = await out.trajectory.frame(i);
            expect(frame.get("atoms").copy("x")).toEqual(
              Object.assign(new Float64Array([i === 0 ? 1.25 : 2.5]), {
                shape: [1],
                dtype: "f64",
              }),
            );
            expect(lammpsCellFromBox(frame.box!).lengths).toEqual([10, 10, 10]);
          }
        } finally {
          out.dispose();
        }
      } finally {
        trajectory.dispose();
      }
    },
  );

  it.each(["xyz", "lammps-dump"])(
    "preserves mixed and nonperiodic boundaries in %s",
    async (format) => {
      const input = TWO_STEPS.replace("pp pp pp", "pp ff pp").replace(
        "pp pp pp",
        "ff ff ff",
      );
      const source = loadTextTrajectory(input, "slab.dump");
      try {
        const payload = await writeTrajectory(source.trajectory, { format });
        const out = loadTextTrajectory(payload.content, payload.suggestedName);
        try {
          const boundaries = [];
          for (const i of [0, 1]) {
            boundaries.push((await out.trajectory.frame(i)).box!.pbc());
          }
          expect(boundaries).toEqual([
            [true, false, true],
            [false, false, false],
          ]);
        } finally {
          out.dispose();
        }
      } finally {
        source.dispose();
      }
    },
  );

  it.each(["xyz", "lammps-dump"])(
    "never silently flattens a rotated cell in %s",
    async (format) => {
      const source = loadTextTrajectory(
        `1
Lattice="10 0 0 0 10 0 0 0 10"
C 1 2 3
1
Lattice="8 6 0 -6 8 0 0 0 10"
C 4 5 6
`,
        "rotated.xyz",
      );
      try {
        // A restricted triclinic dump cannot encode a general cell. If the
        // writer cannot preserve it, the whole export must fail at its index.
        const payload = await writeTrajectory(source.trajectory, {
          format,
        }).catch((error) => {
          expect(format).toBe("lammps-dump");
          expect(String(error)).toMatch(/frame 1\b/i);
        });
        if (!payload) return;
        const out = loadTextTrajectory(payload.content, payload.suggestedName);
        try {
          const h = (await out.trajectory.frame(1)).box!.h();
          try {
            expect(Array.from(h.toCopy())).toEqual([
              8, -6, 0, 6, 8, 0, 0, 0, 10,
            ]);
          } finally {
            h.free();
          }
        } finally {
          out.dispose();
        }
      } finally {
        source.dispose();
      }
    },
  );

  it.each(["steps.xyz", "steps.lammpstrj"])(
    "round-trips coordinates and changing cells in %s",
    async (filename) => {
      const source = loadTextTrajectory(TWO_STEPS, "in.dump");
      try {
        source.trajectory.seek(1);
        const payload = await writeTrajectory(source.trajectory, { filename });
        expect(source.trajectory.currentIndex).toBe(1);
        expect(payload.suggestedName).toBe(filename);
        expect(payload.mime).toBe(
          filename.endsWith("xyz") ? "chemical/x-xyz" : "text/plain",
        );
        const out = loadTextTrajectory(payload.content, payload.suggestedName);
        try {
          expect(out.trajectory.length).toBe(2);
          for (const i of [0, 1]) {
            const before = await source.trajectory.frame(i);
            const after = await out.trajectory.frame(i);
            for (const axis of ["x", "y", "z"]) {
              expect(after.get("atoms").copy(axis)).toEqual(
                before.get("atoms").copy(axis),
              );
            }
            expect(lammpsCellFromBox(after.box!)).toEqual(
              lammpsCellFromBox(before.box!),
            );
          }
        } finally {
          out.dispose();
        }
      } finally {
        source.dispose();
      }
    },
  );

  it("fetches only the inclusive strided range, one async read at a time", async () => {
    const reads: number[] = [];
    let pending = false;
    const traj = Trajectory.fromAsyncProvider({
      length: 8,
      async get(index) {
        expect(pending).toBe(false);
        pending = true;
        reads.push(index);
        await Promise.resolve();
        pending = false;
        const frame = chargedSourceFrame();
        frame.get("atoms").set("x", new Float64Array([index, 0, 0]));
        return frame;
      },
    });
    try {
      const payload = await writeTrajectory(traj, {
        first: 1,
        last: 5,
        stride: 2,
      });
      expect(reads).toEqual([1, 3, 5]);
      expect(payload.suggestedName).toBe("trajectory.xyz");
      const out = loadTextTrajectory(payload.content, payload.suggestedName);
      try {
        expect(out.trajectory.length).toBe(3);
        for (const [i, x] of reads.entries()) {
          const atoms = out.trajectory.get(i)!.get("atoms");
          expect(Array.from(atoms.copy("x") as Float64Array)).toEqual([
            x,
            0,
            0,
          ]);
        }
      } finally {
        out.dispose();
      }
    } finally {
      traj.dispose();
    }
  });

  it("honors separately supplied boxes without consuming them or changing the frames", async () => {
    const source = loadTextTrajectory(TWO_STEPS, "in.dump");
    const box = source.trajectory.currentBox!;
    const traj = new Trajectory([chargedSourceFrame()], [box]);
    try {
      const payload = await writeTrajectory(traj, { format: "lammps-dump" });
      expect(payload.suggestedName).toBe("trajectory.dump");
      const out = loadTextTrajectory(payload.content, payload.suggestedName);
      try {
        expect(lammpsCellFromBox(out.trajectory.currentBox!)).toEqual(
          lammpsCellFromBox(box),
        );
        expect(traj.currentFrame.box).toBeUndefined();
      } finally {
        out.dispose();
      }
    } finally {
      traj.dispose();
      box.free();
      source.dispose();
    }
  });

  it("leaves the displayed frame usable after exporting past both provider caches", async () => {
    const source = loadTextTrajectory(
      "1\nframe\nO 1 2 3\n".repeat(20),
      "in.xyz",
    );
    const asyncTraj = Trajectory.fromAsyncProvider({
      length: 20,
      async get() {
        return chargedSourceFrame();
      },
    });
    try {
      for (const traj of [source.trajectory, asyncTraj]) {
        const displayed = await traj.frame(0);
        await writeTrajectory(traj);
        expect(displayed.has("atoms")).toBe(true);
        expect(traj.currentFrame.has("atoms")).toBe(true);
      }
    } finally {
      asyncTraj.dispose();
      source.dispose();
    }
  });

  it("rejects invalid requests before reading any frames", async () => {
    const reads: number[] = [];
    const provider = {
      async get(i: number): Promise<Frame> {
        reads.push(i);
        throw new Error("unexpected read");
      },
    };
    const partial = Trajectory.fromAsyncProvider(provider);
    partial.recordIndexedLength(2, 3);
    await expect(writeTrajectory(partial, { last: 1 })).rejects.toThrow(
      /not complete/,
    );
    await expect(writeTrajectory(new Trajectory())).rejects.toThrow(
      /empty trajectory/,
    );
    const traj = Trajectory.fromAsyncProvider({ ...provider, length: 3 });
    for (const range of [
      { first: -1 },
      { last: 3 },
      { first: 2, last: 1 },
      { first: 0.5 },
      { last: NaN },
    ]) {
      await expect(writeTrajectory(traj, range)).rejects.toThrow(/frame range/);
    }
    for (const stride of [0, -1, 1.5, Infinity]) {
      await expect(writeTrajectory(traj, { stride })).rejects.toThrow(/stride/);
    }
    for (const options of [
      { format: "pdb" },
      { filename: "out.dcd" },
      { format: "lammps" },
    ]) {
      await expect(writeTrajectory(traj, options)).rejects.toThrow(
        /xyz.*lammps-dump/,
      );
    }
    expect(reads).toEqual([]);
  });

  it("propagates cancellation during a read and skips subsequent reads", async () => {
    const controller = new AbortController();
    const reads: number[] = [];
    const traj = Trajectory.fromAsyncProvider({
      length: 3,
      async get(i) {
        reads.push(i);
        if (i === 1) controller.abort();
        return chargedSourceFrame();
      },
    });
    try {
      const options = { signal: controller.signal };
      await expect(writeTrajectory(traj, options)).rejects.toMatchObject({
        name: "AbortError",
      });
      await expect(writeTrajectory(traj, options)).rejects.toMatchObject({
        name: "AbortError",
      });
      expect(reads).toEqual([0, 1]);
    } finally {
      traj.dispose();
    }
  });

  it("rejects the entire export at the original index of a read or write failure", async () => {
    const reads: number[] = [];
    const traj = Trajectory.fromAsyncProvider({
      length: 6,
      async get(i) {
        reads.push(i);
        if (i === 3) throw new Error("bad offset");
        return chargedSourceFrame();
      },
    });
    try {
      await expect(
        writeTrajectory(traj, { first: 1, stride: 2 }),
      ).rejects.toThrow(/frame 3.*bad offset/);
      expect(reads).toEqual([1, 3]);
      await expect(
        writeTrajectory(traj, { first: 1, format: "lammps-dump" }),
      ).rejects.toThrow(/frame 1.*simbox/i);
    } finally {
      traj.dispose();
    }
  });
});

// ── note topic `optimize-staging-followups` ────────────────────────────────
// "导出路径仍丢列": `exportFrame` (writer.ts:54) calls
// `buildFrameFromScene(sceneIndex, { markSaved: false })` with no source
// frame, so it can only emit the x/y/z/element whitelist — a `charge` the
// loaded file carried never reaches the writer. `buildFrameFromScene` already
// accepts `sourceFrame` and copies the columns across
// (scene_sync.ts:150, pinned by tests/build_frame_from_scene.test.ts); the fix
// is to thread it through `WriteFrameOptions` as an OPTIONAL field, so every
// existing caller keeps compiling.
//
// ASSERTION BOUNDARY (deliberate): text level, on mol2 — NOT on LAMMPS data.
// LAMMPS data also carries charge, but its writer hard-fails a frame with no
// `type` column ("has 3 rows but neither 'type' nor 'type_id'"), so the test
// would go red on a throw rather than on the missing charge — a wrong-reason
// RED. mol2 writes the same scene either way and reports the difference in
// two independent places: the `USER_CHARGES` / `NO_CHARGES` molecule-record
// flag, and a trailing charge field on each `@<TRIPOS>ATOM` line.
//
// Asserting at the materialize boundary instead would only re-test
// `buildFrameFromScene`, which is already covered; the whole point of this
// debt is that the bytes the user downloads lose the column.
//
// Charges are exactly representable in binary (0.5 / -0.25 / 0.125) so the
// text comparison is exact: nothing computes on this path, and a tolerance
// would only hide a narrowing bug.

function mockSceneIndex(atoms: AtomSource, bonds: BondSource): SceneIndex {
  return {
    metaRegistry: { atoms, bonds },
    markAllSaved() {},
  } as unknown as SceneIndex;
}

/** Water carrying `charge` — i.e. what a LAMMPS data load puts on the scene. */
function chargedSourceFrame(): Frame {
  const frame = new Frame();
  const block = new Block();
  block.set("x", new Float64Array([0, 1, 0]));
  block.set("y", new Float64Array([0, 0, 1]));
  block.set("z", new Float64Array([0, 0, 0]));
  block.set("element", ["O", "H", "H"]);
  block.set("name", ["O1", "H1", "H2"]);
  block.set("type", ["O.3", "H", "H"]);
  block.set("charge", new Float64Array([0.5, -0.25, 0.125]));
  frame.set("atoms", block);
  return frame;
}

/** `@<TRIPOS>ATOM` records, split into fields. */
function mol2AtomRecords(text: string): string[][] {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.trim() === "@<TRIPOS>ATOM");
  if (start < 0) return [];
  const records: string[][] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trimStart().startsWith("@<TRIPOS>")) break;
    const trimmed = line.trim();
    if (trimmed.length > 0) records.push(trimmed.split(/\s+/));
  }
  return records;
}

/** Export the charged scene as mol2 through the path under test. */
function exportChargedSceneAsMol2(sourceFrame: Frame): string {
  const atoms = new AtomSource();
  atoms.setFrame(sourceFrame);
  const payload = exportFrame(mockSceneIndex(atoms, new BondSource()), {
    format: "mol2",
    filename: "out.mol2",
    sourceFrame,
  });
  return payload.content as string;
}

describe("exportFrame carries source-frame atom columns", () => {
  it("writes the scene's charge into the mol2 atom records", () => {
    const text = exportChargedSceneAsMol2(chargedSourceFrame());

    // molrs flags the molecule record `USER_CHARGES` when the frame has a
    // charge column and `NO_CHARGES` when it does not — the header alone
    // says whether the column reached the writer.
    expect(text).toContain("USER_CHARGES");
    expect(text).not.toContain("NO_CHARGES");

    // …and the per-atom charge is the trailing field of each ATOM record.
    const records = mol2AtomRecords(text);
    expect(records.length).toBe(3);
    expect(records.map((r) => Number(r[r.length - 1]))).toEqual([
      0.5, -0.25, 0.125,
    ]);
  });

  it("does not mutate the source frame it reads columns out of", () => {
    // Immutability is a documented contract of the build path
    // (build_frame_from_scene.test.ts "does NOT mutate/clear the source
    // frame"); threading `sourceFrame` through the writer must not break it.
    const sourceFrame = chargedSourceFrame();
    exportChargedSceneAsMol2(sourceFrame);

    const after = sourceFrame.has("atoms")
      ? sourceFrame.get("atoms")
      : undefined;
    expect(after?.nRows).toBe(3);
    expect(Array.from((after?.copy("charge") as Float64Array) ?? [])).toEqual([
      0.5, -0.25, 0.125,
    ]);
  });
});

describe("binary writer round-trips", () => {
  it("TRR re-reads to the same coordinates (full precision)", () => {
    const { x, nAtoms } = roundTripX(WATER_GRO, "in.gro", "trr", "trr", true);
    expect(nAtoms).toBe(3);
    expect(x?.[1]).toBeCloseTo(1.0, 3);
  });

  it("DCD re-reads to the right atom count and coordinates", () => {
    const { x, nAtoms } = roundTripX(WATER_GRO, "in.gro", "dcd", "dcd", true);
    expect(nAtoms).toBe(3);
    expect(x?.[1]).toBeCloseTo(1.0, 2);
  });

  it("XTC re-reads within compression tolerance", () => {
    const { x, nAtoms } = roundTripX(WATER_GRO, "in.gro", "xtc", "xtc", true);
    expect(nAtoms).toBe(3);
    expect(x?.[1]).toBeCloseTo(1.0, 1);
  });
});
