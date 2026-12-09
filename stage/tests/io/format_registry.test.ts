/**
 * File-format registries: a plugin adds a whole readable format with one
 * `registerFormatReader` call and a writer with `registerFormatWriter`; both
 * return disposers, and every enumeration reads the live registries.
 */

import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import {
  registerFormatReader,
  SingleFrameReader,
} from "../../src/io/format_readers";
import { registerFormatWriter } from "../../src/io/format_writers";
import {
  type FileFormatDescriptor,
  getAllAcceptExtensions,
  inferFormatFromFilename,
  listFileFormats,
  registerFileFormat,
} from "../../src/io/formats";
import { loadTextTrajectory, readFrames } from "../../src/io/reader";
import {
  isWritableFormat,
  writableFormats,
  writeFrame,
} from "../../src/io/writer";
import "../setup_wasm";

const TOY: FileFormatDescriptor = {
  format: "toy",
  label: "Toy coords",
  description: "One `element x y z` line per atom (.toy)",
  extensions: ["toy"],
  payload: "text",
  streaming: "eager-only",
  ingest: "structure",
};

/** Parse the toy format: one `element x y z` line per atom. */
function parseToy(content: string): Frame {
  const rows = content
    .trim()
    .split("\n")
    .map((line) => line.trim().split(/\s+/));
  const atoms = new Block();
  atoms.set(
    "element",
    rows.map((r) => r[0]),
  );
  atoms.set("x", new Float64Array(rows.map((r) => Number(r[1]))));
  atoms.set("y", new Float64Array(rows.map((r) => Number(r[2]))));
  atoms.set("z", new Float64Array(rows.map((r) => Number(r[3]))));
  const frame = new Frame();
  frame.set("atoms", atoms);
  return frame;
}

function registerToy(): () => void {
  return registerFormatReader(TOY, {
    payload: "text",
    open: (content) => new SingleFrameReader(parseToy(content)),
  });
}

const TOY_FILE = "O 0 0 0\nH 1 0 0\nH 0 1 0\n";

describe("registerFormatReader", () => {
  it("makes a plugin format inferable, listed and readable", () => {
    const dispose = registerToy();
    try {
      expect(inferFormatFromFilename("water.toy")).toBe("toy");
      expect(listFileFormats().map((d) => d.format)).toContain("toy");
      expect(getAllAcceptExtensions().split(",")).toContain(".toy");

      const frames = readFrames(TOY_FILE, "water.toy");
      expect(frames).toHaveLength(1);
      expect(frames[0].get("atoms").nRows).toBe(3);
      for (const frame of frames) frame.free();

      const lazy = loadTextTrajectory(TOY_FILE, "water.toy");
      try {
        expect(lazy.trajectory.get(0)?.get("atoms").nRows).toBe(3);
      } finally {
        lazy.dispose();
      }
    } finally {
      dispose();
    }
  });

  it("removes the format and its reader when disposed", () => {
    registerToy()();
    expect(inferFormatFromFilename("water.toy")).toBeNull();
    expect(listFileFormats().map((d) => d.format)).not.toContain("toy");
    expect(() => readFrames(TOY_FILE, "water.toy")).toThrow(/toy/);
    // Registering again after disposal works.
    registerToy()();
  });

  it("refuses a duplicate format id", () => {
    const dispose = registerToy();
    try {
      expect(registerToy).toThrow(/toy/);
      expect(() =>
        registerFileFormat({ ...TOY, extensions: ["toy2"] }),
      ).toThrow(/toy/);
    } finally {
      dispose();
    }
    expect(inferFormatFromFilename("water.toy")).toBeNull();
  });

  it("refuses an extension another format already claims", () => {
    expect(() =>
      registerFileFormat({ ...TOY, format: "toy-pdb", extensions: ["pdb"] }),
    ).toThrow(/pdb/);
    expect(inferFormatFromFilename("a.pdb")).toBe("pdb");
  });

  it("refuses a reader whose payload differs from its descriptor", () => {
    expect(() =>
      registerFormatReader(TOY, {
        payload: "binary",
        open: () => new SingleFrameReader(new Frame()),
      }),
    ).toThrow(/payload/);
    expect(inferFormatFromFilename("water.toy")).toBeNull();
  });

  it("refuses a streaming plugin format: the worker cannot run it", () => {
    expect(() =>
      registerFormatReader(
        { ...TOY, streaming: "streaming-preferred" },
        {
          payload: "text",
          open: (content) => new SingleFrameReader(parseToy(content)),
        },
      ),
    ).toThrow(/stream/);
    expect(inferFormatFromFilename("water.toy")).toBeNull();
  });
});

describe("registerFormatWriter", () => {
  it("lists the writer in writableFormats and writeFrame uses it", () => {
    const disposeReader = registerToy();
    const disposeWriter = registerFormatWriter("toy", {
      write: (frame) => {
        const atoms = frame.get("atoms");
        return `toy ${atoms.nRows}\n`;
      },
    });
    try {
      expect(writableFormats()).toContain("toy");
      expect(isWritableFormat("toy")).toBe(true);
      const frame = parseToy(TOY_FILE);
      try {
        const payload = writeFrame(frame, { filename: "out.toy" });
        expect(payload.content).toBe("toy 3\n");
        expect(payload.suggestedName).toBe("out.toy");
        expect(payload.mime).toBe("text/plain");
      } finally {
        frame.free();
      }
    } finally {
      disposeWriter();
      disposeReader();
    }
    expect(writableFormats()).not.toContain("toy");
    expect(isWritableFormat("toy")).toBe(false);
  });

  it("refuses a duplicate writer and a writer for an unknown format", () => {
    expect(() => registerFormatWriter("pdb", { write: () => "" })).toThrow(
      /pdb/,
    );
    expect(() =>
      registerFormatWriter("no-such-format", { write: () => "" }),
    ).toThrow(/no-such-format/);
  });
});

describe("built-in formats", () => {
  it("register through the same registries", () => {
    const ids = listFileFormats().map((d) => d.format);
    for (const id of ["pdb", "xyz", "cif", "dcd", "chgcar"]) {
      expect(ids).toContain(id);
    }
    expect(writableFormats()).toContain("pdb");
    expect(writableFormats()).not.toContain("sdf");
  });

  it("round-trip XYZ and PDB", () => {
    const xyz = readFrames("2\nwater\nO 0 0 0\nH 1 0 0\n", "a.xyz");
    try {
      for (const format of ["xyz", "pdb"]) {
        const payload = writeFrame(xyz[0], { format });
        const back = readFrames(payload.content as string, `b.${format}`);
        try {
          expect(back[0].get("atoms").nRows).toBe(2);
          expect(
            Array.from(back[0].get("atoms").copy("x") as Float64Array),
          ).toEqual([0, 1]);
        } finally {
          for (const frame of back) frame.free();
        }
      }
    } finally {
      for (const frame of xyz) frame.free();
    }
  });
});
