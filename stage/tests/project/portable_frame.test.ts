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
  it("round-trips frame metadata alongside atoms and bonds through JSON", () => {
    const src = waterFrame();
    src.setMeta("title", "Water");
    src.setMeta("__proto__", "literal key");
    src.setMeta("energy", -12.5);
    src.setMeta("timestep", 18446744073709551615n);
    src.setMeta("offset", -9223372036854775808n);
    src.setMeta("run", { steps: [1, 2], label: null });
    const portable = JSON.parse(JSON.stringify(frameToPortable(src)));
    expect(portable.buffers.length).toBeGreaterThan(0);
    const dst = portableToFrame(portable, "test");
    try {
      expect(dst.metaKeys()).toEqual(src.metaKeys());
      for (const key of src.metaKeys()) {
        expect(dst.getMeta(key)).toEqual(src.getMeta(key));
      }
      expect(dst.keys()).toEqual(src.keys());
      for (const name of src.keys()) {
        const original = src.get(name);
        const restored = dst.get(name);
        expect(restored.keys()).toEqual(original.keys());
        for (const key of original.keys()) {
          expect(restored.copy(key)).toEqual(original.copy(key));
        }
      }
    } finally {
      src.free();
      dst.free();
    }
  });

  it("preserves project metadata insertion order for numeric and named keys", () => {
    const src = new Frame();
    src.setMeta("title", "Run");
    src.setMeta("10", 10.5);
    src.setMeta("2", 42n);
    src.setMeta("01", null);
    src.setMeta("0", { samples: [1e300, null, -1e300] });
    src.setMeta("__proto__", "literal key");
    const portable = JSON.parse(JSON.stringify(frameToPortable(src)));
    const dst = portableToFrame(portable, "project.dataSource[run].frames[0]");
    try {
      for (const key of src.metaKeys()) {
        expect(dst.getMeta(key)).toEqual(src.getMeta(key));
      }
      expect(dst.metaKeys()).toEqual(src.metaKeys());
    } finally {
      dst.free();
      src.free();
    }
  });

  it.each(["[1e400]", '{"samples":[{"energy":-1e400}]}'])(
    "rejects nonfinite numbers in project metadata JSON %s with the frame and key",
    (json) => {
      const context = "project.dataSource[run].frames[3]";
      const portable = {
        blocks: {},
        buffers: [],
        meta: { run: { dtype: "json" as const, data: JSON.parse(json) } },
      };
      expect(() => portableToFrame(portable, context).free()).toThrow(
        `${context}: meta.run`,
      );
    },
  );

  it("loads an older project frame without metadata", () => {
    const frame = portableToFrame({ blocks: {}, buffers: [] }, "test");
    try {
      expect(frame.metaKeys()).toEqual([]);
    } finally {
      frame.free();
    }
  });

  it("identifies the project frame and key for malformed metadata", () => {
    const context = "project.dataSource[run].frames[3]";
    const portable = {
      blocks: {},
      buffers: [],
      meta: { timestep: { dtype: "u64" as const, data: "-1" } },
    };
    expect(() => portableToFrame(portable, context)).toThrow(
      `${context}: meta.timestep`,
    );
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
