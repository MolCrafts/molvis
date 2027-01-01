import { XyzStream } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it, rstest } from "@rstest/core";
import { AtomSource } from "../../src/entity_source";
import { viewAtomCoords } from "../../src/io/atom_coords";
import { loadBinaryTrajectory, loadTextTrajectory } from "../../src/io/reader";
import { buildMultiDcd } from "../fixtures/dcd";
import "../setup_wasm";

const XYZ_TRAJECTORY_FIXTURE = `2
frame 0
H 0.0 0.0 0.0
He 1.0 0.0 0.0
2
frame 1
H 2.0 0.0 0.0
He 3.0 0.0 0.0
`;

// Blank lines between frames / trailing blanks are common from ASE and
// some MD exporters. molrs XYZReader::len() used to throw
// "XYZ len error: invalid atom count:" on these files.
const XYZ_TRAJECTORY_WITH_BLANKS = `2
frame 0
H 0.0 0.0 0.0
He 1.0 0.0 0.0

2
frame 1
H 2.0 0.0 0.0
He 3.0 0.0 0.0

`;

// Extended-XYZ declares its element column via the `Properties=` header. With
// `species:S:1` the molrs reader emits a `species` column, not `element`; the
// reader must normalize it so per-element coloring / bonds / RDF still work.
const EXTXYZ_SPECIES_FIXTURE = `3
Lattice="10 0 0 0 10 0 0 0 10" Properties=species:S:1:pos:R:3 frame 0
C 0.0 0.0 0.0
H 1.0 0.0 0.0
O 0.0 1.0 0.0
`;

const XYZ_CONNCT_FIXTURE = `3
name=water Connct="[0,1,0,2]"
O 0.0 0.0 0.0
H 1.0 0.0 0.0
H 0.0 1.0 0.0
`;

// LAMMPS `dump local` bond overlay as written by molrs
// `write_lammps_dump_local`: `ITEM: ENTRIES batom1 batom2 [btype]` and no
// atoms block. The endpoints are 1-based atom ids, not row indices.
const DUMP_LOCAL_BONDS_FIXTURE = `ITEM: TIMESTEP
0
ITEM: NUMBER OF ENTRIES
2
ITEM: BOX BOUNDS pp pp pp
0.0 10.0
0.0 10.0
0.0 10.0
ITEM: ENTRIES batom1 batom2 btype
1 2 1
2 3 1
`;

describe("lazy reader lifetime", () => {
  it("keeps displayed DCD coordinates readable across eviction and seeking back", async () => {
    const bytes = buildMultiDcd(Array.from({ length: 17 }, (_, i) => i));
    const { trajectory, dispose } = loadBinaryTrajectory(bytes, "traj.dcd");
    const displayed = new AtomSource();
    try {
      const first = trajectory.currentFrame;
      displayed.setFrame(first);
      const axes = ["x", "y", "z"];
      const original = axes.map((axis) => displayed.frameBlock!.copy(axis));

      for (let i = 1; i <= 16; i++) {
        const frame = await trajectory.frame(i);
        expect(viewAtomCoords(frame.get("atoms"))!.x[0]).toBe(i);
      }
      expect(trajectory.currentIndex).toBe(0);
      expect(axes.map((axis) => displayed.frameBlock!.view(axis))).toEqual(
        original,
      );

      trajectory.seek(16);
      expect(trajectory.seek(0)).toBe(true);
      const revisited = trajectory.currentFrame;
      expect(revisited).not.toBe(first);
      expect(axes.map((axis) => revisited.get("atoms").view(axis))).toEqual(
        original,
      );
    } finally {
      displayed.setFrame(null);
      dispose();
    }
  });

  it.each(["restored", "appended"])(
    "rejects reads after disposal when a reader frame was %s",
    async (slot) => {
      const { trajectory, dispose } = loadTextTrajectory(
        XYZ_TRAJECTORY_FIXTURE,
        "traj.xyz",
      );
      const index = slot === "restored" ? 0 : trajectory.indexedLength;
      try {
        const original = trajectory.currentFrame;
        if (slot === "restored") {
          // Undo a replacement by restoring the original reader handle.
          trajectory.replaceFrame(0, trajectory.get(1)!);
          expect(trajectory.currentFrame).not.toBe(original);
          trajectory.replaceFrame(0, original);
        } else {
          // Close a loop by repeating the first frame at the end.
          trajectory.addFrame(original);
          trajectory.seek(index);
        }
        expect(trajectory.currentFrame).toBe(original);
        expect(trajectory.get(index)).toBe(original);
        expect(await trajectory.frame(index)).toBe(original);
        expect(original.get("atoms").nRows).toBe(2);
      } finally {
        dispose();
      }

      dispose();
      expect(() => trajectory.get(1)).toThrow(/disposed/i);
      expect(() => trajectory.get(index)).toThrow(/disposed/i);
      expect(() => trajectory.currentFrame).toThrow(/disposed/i);
      await expect(trajectory.frame(index)).rejects.toThrow(/disposed/i);
    },
  );

  it("releases cached frames and the reader once and rejects further reads", async () => {
    const { trajectory, dispose } = loadTextTrajectory(
      XYZ_TRAJECTORY_FIXTURE,
      "traj.xyz",
    );
    const releaseFrame = rstest.spyOn(trajectory.currentFrame, "free");
    const releaseReader = rstest.spyOn(XyzStream.prototype, "free");
    try {
      dispose();
      dispose();
      expect(releaseFrame).toHaveBeenCalledTimes(1);
      expect(releaseReader).toHaveBeenCalledTimes(1);
      expect(() => trajectory.get(0)).toThrow(/disposed/i);
      await expect(trajectory.frame(1)).rejects.toThrow(/disposed/i);
    } finally {
      releaseReader.mockRestore();
      releaseFrame.mockRestore();
    }
  });
});

describe("loadTextTrajectory", () => {
  it("opens xyz content lazily as a trajectory", () => {
    const bundle = loadTextTrajectory(XYZ_TRAJECTORY_FIXTURE, "traj.xyz");

    try {
      expect(bundle.trajectory.length).toBe(2);

      const firstCoords = viewAtomCoords(
        bundle.trajectory.get(0)!.get("atoms"),
      );
      const secondCoords = viewAtomCoords(
        bundle.trajectory.get(1)!.get("atoms"),
      );

      expect(firstCoords?.x[0]).toBe(0);
      expect(firstCoords?.x[1]).toBe(1);
      expect(secondCoords?.x[0]).toBe(2);
      expect(secondCoords?.x[1]).toBe(3);
    } finally {
      bundle.dispose();
    }
  });

  it("opens multi-frame xyz with inter-frame and trailing blank lines", () => {
    const bundle = loadTextTrajectory(XYZ_TRAJECTORY_WITH_BLANKS, "traj.xyz");

    try {
      expect(bundle.trajectory.length).toBe(2);
      const firstCoords = viewAtomCoords(
        bundle.trajectory.get(0)!.get("atoms"),
      );
      const secondCoords = viewAtomCoords(
        bundle.trajectory.get(1)!.get("atoms"),
      );
      expect(firstCoords?.x[0]).toBe(0);
      expect(secondCoords?.x[0]).toBe(2);
    } finally {
      bundle.dispose();
    }
  });

  it("normalizes the extended-XYZ `species` column to canonical `element`", () => {
    const bundle = loadTextTrajectory(EXTXYZ_SPECIES_FIXTURE, "traj.xyz");

    try {
      const atoms = bundle.trajectory.get(0)!.get("atoms");
      expect(atoms.dtype("element")).toBe("string");
      expect([...(atoms.copy("element") as string[])]).toEqual(["C", "H", "O"]);
    } finally {
      bundle.dispose();
    }
  });

  it("loads zero-based Connct pairs as canonical bonds", () => {
    const bundle = loadTextTrajectory(XYZ_CONNCT_FIXTURE, "water.xyz");

    try {
      const bonds = bundle.trajectory.get(0)!.get("bonds");
      expect(bonds.nRows).toBe(2);
      expect(Array.from(bonds.copy("atomi") as BigUint64Array, Number)).toEqual(
        [0, 0],
      );
      expect(Array.from(bonds.copy("atomj") as BigUint64Array, Number)).toEqual(
        [1, 2],
      );
    } finally {
      bundle.dispose();
    }
  });

  it("opens a bond-only .dump.local overlay and renames entries to bonds", () => {
    const bundle = loadTextTrajectory(
      DUMP_LOCAL_BONDS_FIXTURE,
      "bonds.dump.local",
    );

    try {
      const frame = bundle.trajectory.get(0);
      expect(frame?.has("entries")).toBe(false);
      const bonds = frame?.has("bonds") ? frame.get("bonds") : undefined;
      expect(bonds?.nRows).toBe(2);
      expect(bonds?.dtype("batom1")).toBeDefined();
      expect(bonds?.dtype("batom2")).toBeDefined();
      expect(bonds?.dtype("btype")).toBeDefined();
      // A bond-only overlay must not trip the "frame has 0 atoms" guard.
      expect(frame?.has("atoms")).toBe(false);
    } finally {
      bundle.dispose();
    }
  });
});

it("keeps the destination frame alive while replaying a gap larger than the reader cache", async () => {
  const bundle = loadTextTrajectory(
    XYZ_TRAJECTORY_FIXTURE.repeat(12),
    "long.xyz",
  );
  try {
    const target = await bundle.trajectory.frame(23);
    for (let index = 0; index < 23; index++)
      await bundle.trajectory.frame(index);
    expect(Array.from(target.get("atoms").copy("x") as Float64Array)).toEqual([
      2, 3,
    ]);
  } finally {
    bundle.dispose();
  }
});
