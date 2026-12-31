import { toDomainUint } from "@molcrafts/molvis-core";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { checkProject } from "../../src/project";
import {
  frameToPortable,
  portableToFrame,
} from "../../src/project/portable_frame";
import { v3Project } from "./project_fixture";

function waterFrame(): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("element", ["O", "H", "H"]);
  atoms.set("x", new Float64Array([0, 0.96, -0.24]));
  atoms.set("y", new Float64Array([0, 0, 0.93]));
  atoms.set("z", new Float64Array([0, 0, 0]));
  frame.set("atoms", atoms);
  const bonds = new Block();
  bonds.set("atomi", toDomainUint([0, 0]));
  bonds.set("atomj", toDomainUint([1, 2]));
  bonds.set("bond_type", toDomainUint([1, 1]));
  bonds.set("bond_number", toDomainUint([1, 1]));
  frame.set("bonds", bonds);
  return frame;
}

describe("portable frame wire for project files", () => {
  it("round-trips element and bond topology", () => {
    const src = waterFrame();
    const portable = frameToPortable(src);
    expect(portable.buffers.length).toBeGreaterThan(0);
    const dst = portableToFrame(portable, "test");
    const els = dst.get("atoms").copy("element") as string[];
    expect([...els]).toEqual(["O", "H", "H"]);
    const types = dst.get("bonds").view("bond_type") as BigUint64Array;
    expect(types && Array.from(types, Number)).toEqual([1, 1]);
    src.free();
    dst.free();
  });
});

describe("checkProject", () => {
  it("rejects garbage and a format this MolVis does not write", () => {
    expect(() => checkProject(null)).toThrow(/not a JSON object/);
    expect(() => checkProject({ format: "nope" })).toThrow(
      /unsupported format "nope"/,
    );
    expect(() =>
      checkProject({ ...v3Project(), format: "molvis.project/v2", version: 2 }),
    ).toThrow(
      /unsupported format "molvis.project\/v2" version 2; this MolVis reads molvis.project\/v3/,
    );
  });
});
