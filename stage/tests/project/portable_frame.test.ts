import { toDomainUint } from "@molcrafts/molvis-core";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { BALL_AND_STICK } from "../../src/artist/representation";
import { upgradeProject } from "../../src/project";
import {
  frameToPortable,
  portableToFrame,
} from "../../src/project/portable_frame";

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

describe("upgradeProject", () => {
  it("upgrades v1 documents", () => {
    expect(
      upgradeProject({
        format: "molvis.project/v1",
        version: 1,
        createdAt: new Date().toISOString(),
        view: {
          camera: {
            alpha: 0,
            beta: 0,
            radius: 10,
            target: [0, 0, 0],
            position: [0, 0, 10],
            up: [0, 1, 0],
          },
          representation: {
            ...BALL_AND_STICK,
            atomShading: "lit",
            bondShading: "lit",
            atomOutline: 0,
            bondOutline: 0,
            outlineEnabled: false,
            bondColorMode: "split",
          },
          showBox: true,
        },
        pipeline: [
          {
            id: "ds0",
            type: "DataSource",
            enabled: true,
            selection_scope_id: null,
            source_owner_id: null,
            dataSource: {
              typeName: "MemoryDataSource",
              filename: "Scene",
              sourceType: "backend",
              contributedBlocks: [],
              frames: [],
            },
          },
        ],
      }).objects[0].pipeline.map((entry) => entry.type),
    ).toEqual(["data-source"]);
  });

  it("rejects garbage", () => {
    expect(() => upgradeProject(null)).toThrow(/not a JSON object/);
    expect(() => upgradeProject({ format: "nope" })).toThrow(
      /unsupported format "nope"/,
    );
  });
});
