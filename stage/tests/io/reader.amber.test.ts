import { readFileSync } from "node:fs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { lammpsCellFromBox } from "../../src/io/box_lammps";
import { describeFormat, loadTextTrajectory } from "../../src/io/reader";
import { composeSources } from "../../src/system/source_composition";

const topology = readFileSync(
  new URL("./fixtures/water.prmtop", import.meta.url),
  "utf8",
);
const restart = readFileSync(
  new URL("./fixtures/water.inpcrd", import.meta.url),
  "utf8",
);

describe("AMBER text files", () => {
  it("opens topology and coordinates as read-only single frames", () => {
    for (const format of ["prmtop", "inpcrd"] as const) {
      expect(describeFormat(format)).toMatchObject({
        payload: "text",
        streaming: "eager-only",
        ingest: "structure",
        writable: false,
      });
    }
    const top = loadTextTrajectory(topology, "water.prmtop");
    const coords = loadTextTrajectory(restart, "water.inpcrd");
    try {
      expect(top.trajectory.length).toBe(1);
      const frame = top.trajectory.get(0)!;
      const atoms = frame.get("atoms");
      expect(atoms.nRows).toBe(3);
      expect([...(atoms.copy("id") as BigUint64Array)]).toEqual([1n, 2n, 3n]);
      for (const axis of ["x", "y", "z"]) expect(atoms.has(axis)).toBe(false);
      const bonds = frame.get("bonds");
      expect([...(bonds.copy("atomi") as BigUint64Array)]).toEqual([0n, 0n]);
      expect([...(bonds.copy("atomj") as BigUint64Array)]).toEqual([1n, 2n]);
      expect(frame.get("angles").nRows).toBe(1);

      expect(coords.trajectory.length).toBe(1);
      const positions = coords.trajectory.get(0)!;
      expect(lammpsCellFromBox(positions.box!).lengths).toEqual([10, 11, 12]);
      const xyz = positions.get("atoms");
      expect([...(xyz.copy("x") as Float64Array)]).toEqual([1, 1.9572, 0.76]);
      expect([...(xyz.copy("y") as Float64Array)]).toEqual([2, 2, 2.927]);
      expect([...(xyz.copy("z") as Float64Array)]).toEqual([3, 3, 3]);
    } finally {
      top.dispose();
      coords.dispose();
    }
  });

  it("leaves a nonperiodic restart without a box", () => {
    const coords = loadTextTrajectory(
      "ion\n     1\n  -1.5000000   0.0000000   2.0000000\n",
      "ion.rst7",
    );
    try {
      const frame = coords.trajectory.get(0)!;
      expect(frame.box).toBeUndefined();
      expect(frame.get("atoms").nRows).toBe(1);
    } finally {
      coords.dispose();
    }
  });

  it("composes a parm7 with an rst7 without losing topology names", async () => {
    const top = loadTextTrajectory(topology, "water.parm7");
    const coords = loadTextTrajectory(restart, "water.rst7");
    try {
      const frame = await composeSources(
        [
          { id: "topology", trajectory: top.trajectory },
          { id: "restart", trajectory: coords.trajectory },
        ],
        0,
      );
      try {
        const atoms = frame.get("atoms");
        expect([...(atoms.copy("name") as string[])]).toEqual([
          "O",
          "H1",
          "H2",
        ]);
        expect([...(atoms.copy("type") as string[])]).toEqual([
          "OW",
          "HW",
          "HW",
        ]);
        expect((atoms.copy("charge") as Float64Array)[0]).toBeCloseTo(-0.834);
        expect(frame.get("bonds").nRows).toBe(2);
        expect((atoms.copy("x") as Float64Array)[1]).toBe(1.9572);
        expect(lammpsCellFromBox(frame.box!).lengths).toEqual([10, 11, 12]);
      } finally {
        frame.free();
      }
    } finally {
      top.dispose();
      coords.dispose();
    }
  });

  it("rejects empty or truncated inputs with the format in the error", () => {
    for (const text of ["", topology.split("%FLAG BONDS_INC_HYDROGEN")[0]]) {
      expect(() => loadTextTrajectory(text, "water.parm7")).toThrow(
        /AMBER.*prmtop/i,
      );
    }
    for (const text of ["", "water\n     3\n   1.0000000\n"]) {
      expect(() => loadTextTrajectory(text, "water.rst7")).toThrow(
        /AMBER.*inpcrd/i,
      );
    }
  });

  it("explains that a binary NetCDF restart needs ASCII input", () => {
    const netcdf = "CDF\x02\0\0\0\0\0\0\0\n\0\0\0\x02";
    expect(() => loadTextTrajectory(netcdf, "water.rst7")).toThrow(
      /inpcrd.*NetCDF/i,
    );
  });
});

describe("AMBER record boundaries", () => {
  const salt = readFileSync(
    new URL("./fixtures/salt.prmtop", import.meta.url),
    "utf8",
  );

  it("opens a bondless topology with both declared residues", () => {
    const top = loadTextTrajectory(salt, "salt.parm7");
    try {
      const atoms = top.trajectory.get(0)!.get("atoms");
      expect([...(atoms.copy("res_name") as string[])]).toEqual(["Na+", "Cl-"]);
    } finally {
      top.dispose();
    }
  });

  it.each([
    { cut: "before labels", text: salt.split("%FLAG RESIDUE_LABEL")[0] },
    { cut: "before pointers", text: salt.split("%FLAG RESIDUE_POINTER")[0] },
    { cut: "between pointers", text: salt.trimEnd().slice(0, -8) },
  ])("rejects a topology cut $cut despite complete atoms", ({ text }) => {
    expect(() => loadTextTrajectory(text, "salt.prmtop").dispose()).toThrow(
      /AMBER.*prmtop/i,
    );
  });

  // IFBOX is the 28th POINTERS entry. All bonded terms precede the box.
  const withBox = topology.replace(
    "       0       3       0\n       0\n%FLAG ATOM_NAME",
    "       1       3       0\n       0\n%FLAG ATOM_NAME",
  );
  const periodic = `${withBox}%FLAG SOLVENT_POINTERS
%FORMAT(3I8)
       0       1       1
%FLAG ATOMS_PER_MOLECULE
%FORMAT(10I8)
       3
%FLAG BOX_DIMENSIONS
%FORMAT(5E16.8)
  9.00000000E+01  2.00000000E+01  2.10000000E+01  2.20000000E+01
`;

  it("opens a periodic topology with its declared cell", () => {
    const top = loadTextTrajectory(periodic, "water.prmtop");
    try {
      const frame = top.trajectory.get(0)!;
      expect(frame.getMeta("IFBOX")).toBe(1n);
      expect(lammpsCellFromBox(frame.box!).lengths).toEqual([20, 21, 22]);
    } finally {
      top.dispose();
    }
  });

  it.each([
    "SOLVENT_POINTERS",
    "ATOMS_PER_MOLECULE",
    "BOX_DIMENSIONS",
  ])("rejects a periodic topology cut before %s", (flag) => {
    const text = periodic.split(`%FLAG ${flag}`)[0];
    expect(() => loadTextTrajectory(text, "water.parm7").dispose()).toThrow(
      /AMBER.*prmtop/i,
    );
  });

  const ion =
    "ion\n     1  1.0000000E+00\n   1.0000000   2.0000000   3.0000000\n";
  const untimed = ion.replace("  1.0000000E+00", "");
  const velocity = "   0.0010000   0.0020000   0.0030000\n";
  const cell =
    "  10.0000000  11.0000000  12.0000000  90.0000000  90.0000000  90.0000000\n";

  it.each([
    { variant: "time only", data: ion + cell },
    { variant: "time and velocities", data: ion + velocity + cell },
    { variant: "velocities only", data: untimed + velocity + cell },
    { variant: "neither", data: untimed + cell },
  ])("keeps the box in a one-atom restart ($variant)", ({ data }) => {
    const coords = loadTextTrajectory(data, "ion.rst7");
    try {
      const frame = coords.trajectory.get(0)!;
      expect(frame.box).toBeDefined();
      expect(lammpsCellFromBox(frame.box!).lengths).toEqual([10, 11, 12]);
    } finally {
      coords.dispose();
    }
  });

  it("leaves a timed restart with just velocities nonperiodic", () => {
    const coords = loadTextTrajectory(ion + velocity, "ion.rst7");
    try {
      expect(coords.trajectory.get(0)!.box).toBeUndefined();
    } finally {
      coords.dispose();
    }
  });

  it.each([
    1, 2, 4, 5,
  ])("rejects a timed restart cut after %i box fields", (n) => {
    const text = ion + cell.slice(0, n * 12);
    expect(() => loadTextTrajectory(text, "ion.inpcrd").dispose()).toThrow(
      /AMBER.*inpcrd/i,
    );
  });

  // Put the pointer last so cutting it leaves all bonded terms intact.
  const start = topology.indexOf("%FLAG RESIDUE_POINTER");
  const end = topology.indexOf("%FLAG AMBER_ATOM_TYPE");
  const withoutPointer = topology.slice(0, start) + topology.slice(end);
  const pointer = topology.slice(start, end);

  it.each([
    { indent: "space", prefix: " " },
    { indent: "tab", prefix: "\t" },
  ])("reads the sole residue pointer after a $indent", ({ prefix }) => {
    const section = withoutPointer + prefix + pointer;
    const top = loadTextTrajectory(section, "water.prmtop");
    try {
      const atoms = top.trajectory.get(0)!.get("atoms");
      expect([...(atoms.copy("res_name") as string[])]).toEqual([
        "WAT",
        "WAT",
        "WAT",
      ]);
    } finally {
      top.dispose();
    }
  });

  it.each([
    " ",
    "\t",
  ])("rejects an empty indented residue pointer (%j)", (prefix) => {
    const cut = withoutPointer + prefix + pointer.trimEnd().slice(0, -8);
    expect(() => loadTextTrajectory(cut, "water.parm7").dispose()).toThrow(
      /AMBER.*prmtop/i,
    );
  });

  it("opens a single residue with its pointer in the final section", () => {
    const top = loadTextTrajectory(withoutPointer + pointer, "water.prmtop");
    try {
      expect(top.trajectory.get(0)!.get("bonds").nRows).toBe(2);
    } finally {
      top.dispose();
    }
  });

  it.each([
    { cut: "before", tail: "" },
    { cut: "inside", tail: pointer.slice(0, pointer.lastIndexOf("       1")) },
  ])("rejects a cut $cut the sole residue pointer", ({ tail }) => {
    expect(() =>
      loadTextTrajectory(withoutPointer + tail, "water.parm7").dispose(),
    ).toThrow(/AMBER.*prmtop/i);
  });

  const pair =
    "salt\n     2\n" +
    "   1.0000000   2.0000000   3.0000000   4.0000000   5.0000000   6.0000000\n";
  const timedPair = pair.replace("     2\n", "     2  1.0000000E+00\n");
  const lengths = `${cell.slice(0, 36)}\n`;
  const velocities = velocity.trimEnd() + velocity;

  // Three lengths form a complete box but cannot be two velocity triples.
  it.each([
    { variant: "time only", data: timedPair + lengths },
    { variant: "time and velocities", data: timedPair + velocities + lengths },
    { variant: "velocities only", data: pair + velocities + lengths },
    { variant: "neither", data: pair + lengths },
  ])("keeps a three-length box for two atoms ($variant)", ({ data }) => {
    const coords = loadTextTrajectory(data, "salt.rst7");
    try {
      const frame = coords.trajectory.get(0)!;
      expect(lammpsCellFromBox(frame.box!).lengths).toEqual([10, 11, 12]);
    } finally {
      coords.dispose();
    }
  });

  it.each([1, 2, 4, 5])("rejects %i trailing fields for two atoms", (n) => {
    const text = timedPair + cell.slice(0, n * 12);
    expect(() => loadTextTrajectory(text, "salt.inpcrd").dispose()).toThrow(
      /AMBER.*inpcrd/i,
    );
  });
});
