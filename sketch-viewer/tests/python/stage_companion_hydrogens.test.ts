import { AtomSpecies } from "@molcrafts/molvis-core";
import {
  Conformer,
  Frame,
  fillAtomicNumbers,
} from "@molcrafts/molvis-core/molrs";
import type { MoleculeData } from "@molcrafts/molvis-sketch";
import { expect, it, rstest } from "@rstest/core";

rstest.mock("@molcrafts/molvis-core/element-picker", () => ({}));
rstest.doMock("@molcrafts/molvis-stage", () => ({
  Conformer,
  Frame,
  fillAtomicNumbers,
  Trajectory: class {
    constructor(readonly frames: Frame[]) {}
  },
  Molvis: class {
    world = { fit() {} };
    replaceScene({ frames }: { frames: Frame[] }) {
      receiveFrame(frames[0]);
    }
    execute() {
      return { frame: new Frame(), atomIds: [] };
    }
  },
}));

const receiveFrame = rstest.fn((frame: Frame) => {
  const atoms = frame.get("atoms");
  const bonds = frame.get("bonds");
  try {
    const elements = new AtomSpecies(atoms).symbols();
    const from = bonds.copy("atomi") as BigUint64Array;
    const to = bonds.copy("atomj") as BigUint64Array;
    return {
      elements: [...elements].sort(),
      bonds: Array.from(from, (row, i) =>
        [elements[Number(row)], elements[Number(to[i])]].sort().join("-"),
      ).sort(),
    };
  } finally {
    bonds.free();
    atoms.free();
    frame.free();
  }
});

it("sends only drawn hydrogen atoms to linked 3D and preserves their bond partners", async () => {
  const { StageCompanion } = await import("../../src/python/stage_companion");
  const drawing: MoleculeData = {
    atoms: [
      { element: "C", x: 0, y: 0, hydrogens: 3 },
      { element: "O", x: 1.5, y: 0, hydrogens: 1 },
    ],
    bonds: [{ i: 0, j: 1, order: 1 }],
  };
  const companion = new StageCompanion({} as HTMLElement, () => drawing);
  await companion.write(drawing);
  expect(receiveFrame).toHaveLastReturnedWith({
    elements: ["C", "O"],
    bonds: ["C-O"],
  });

  drawing.atoms[1].hydrogens = 0;
  drawing.atoms.push({ element: "H", x: 2, y: 1 });
  drawing.bonds.push({ i: 1, j: 2, order: 1 });
  await companion.write(drawing);
  expect(receiveFrame).toHaveLastReturnedWith({
    elements: ["C", "H", "O"],
    bonds: ["C-O", "H-O"],
  });
});
