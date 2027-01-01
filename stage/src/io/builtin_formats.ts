/**
 * Registers the molrs readers and writers of the built-in formats through
 * the same calls a plugin uses (`registerFormatReader`,
 * `registerFormatWriter`). Imported for its side effect by `reader.ts` and
 * `writer.ts`; listed in `stage/package.json` `sideEffects`.
 */

import {
  CifReader,
  type Frame,
  fillSymbols,
  GroReader,
  Mol2Reader,
  readChgcar,
  readCube,
  readXsf,
  VaspPoscarReader,
  writeCif,
  writeCube,
  writeDcd,
  writeGro,
  writeLammpsData,
  writeLammpsDump,
  writeMol2,
  writePdb,
  writePoscar,
  writeTrr,
  writeXsf,
  writeXtc,
  writeXyz,
} from "@molcrafts/molvis-core/molrs";
import { frameWithBox } from "../pipeline/draw_box";
import type { StreamFormat } from "../transport/trajectory_worker/protocol";
import {
  type MolrsTrajStream,
  makeStream,
  parseStreamFrame,
  takeFrameOffsets,
  writeStreamInput,
} from "../transport/trajectory_worker/streams";
import { DType } from "../utils/dtype";
import { readAmberRestart, readAmberTopology } from "./amber";
import { CELL_TILT_EPS } from "./box_lammps";
import {
  type FormatReader,
  type MultiFrameReader,
  registerFormatReader,
  SingleFrameReader,
} from "./format_readers";
import { type FormatWriter, registerFormatWriter } from "./format_writers";
import { describeFormat } from "./formats";
import { normalizeAtomElements } from "./normalize_coords";

/**
 * A whole in-memory file read through its molrs `*Stream`: molrs indexes the
 * frame boundaries once, then decodes one frame per `readFrame`. The formats
 * molrs reads as streams have no per-format reader class.
 */
class StreamFrameReader implements MultiFrameReader {
  private readonly offsets: Array<{ byteOffset: number; byteLen: number }>;
  private readonly parser: MolrsTrajStream;

  constructor(
    private readonly bytes: Uint8Array,
    makeParser: () => MolrsTrajStream,
  ) {
    const indexer = makeParser();
    try {
      indexer.hintTotalBytes(bytes.byteLength);
      writeStreamInput(indexer, bytes);
      this.offsets = [
        ...takeFrameOffsets(indexer.feedIndexChunk(0, bytes.byteLength)),
        ...takeFrameOffsets(indexer.finishIndex()),
      ];
      this.parser = makeParser();
      // DCD and PDB decode against the header the indexer saw; the other
      // formats report an empty state.
      const decoderState = indexer.decoderState();
      if (decoderState && decoderState.length > 0) {
        this.parser.setDecoderState(decoderState);
      }
    } finally {
      indexer.free();
    }
  }

  len(): number {
    return this.offsets.length;
  }

  readFrame(index: number): Frame | undefined {
    const pos = this.offsets[index];
    if (!pos) return undefined;
    return parseStreamFrame(
      this.parser,
      this.bytes.subarray(pos.byteOffset, pos.byteOffset + pos.byteLen),
    );
  }

  free(): void {
    this.parser.free();
  }
}

function textStream(format: StreamFormat): FormatReader {
  return {
    payload: "text",
    open: (content) =>
      new StreamFrameReader(new TextEncoder().encode(content), () =>
        makeStream(format),
      ),
  };
}

/** Coordinate-only binary trajectories: topology comes from a paired file. */
function binaryStream(format: StreamFormat): FormatReader {
  return {
    payload: "binary",
    requiresAtoms: false,
    open: (bytes) => new StreamFrameReader(bytes, () => makeStream(format)),
  };
}

/** Read an XSF structure; animated files and bare grids are refused. */
function readXsfStructure(content: string): Frame {
  // MolRS accepts PRIMCOORD under arbitrary headings and supplies a
  // unit cell when PRIMVEC is absent. Check the first non-comment line.
  const header = /^[ \t\uFEFF]*([^#\s].*)/m
    .exec(content)?.[1]
    .trim()
    .toUpperCase();
  if (header !== "CRYSTAL" && header !== "MOLECULE") {
    throw new Error("Expected a CRYSTAL or MOLECULE header.");
  }
  if (header === "CRYSTAL" && !/^[ \t]*PRIMVEC[ \t]*$/im.test(content)) {
    throw new Error("Expected a PRIMVEC section for CRYSTAL.");
  }
  const frame = readXsf(content);
  // MolRS can return an empty frame for unrecognized text.
  if (!frame.has("atoms") || frame.get("atoms").nRows === 0) {
    frame.free();
    throw new Error("Expected atoms in a PRIMCOORD section.");
  }
  // MOLECULE has a nonperiodic unit box in MolRS, but no file cell.
  if (!frame.box?.pbc().some(Boolean)) frame.box = undefined;
  return frame;
}

const BUILTIN_READERS: ReadonlyArray<readonly [string, FormatReader]> = [
  ["pdb", textStream("pdb")],
  ["xyz", textStream("xyz")],
  ["cif", { payload: "text", open: (content) => new CifReader(content) }],
  [
    "xsf",
    {
      payload: "text",
      open: (content) => new SingleFrameReader(readXsfStructure(content)),
    },
  ],
  ["lammps", textStream("lammps")],
  ["lammps-dump", textStream("lammps-dump")],
  ["sdf", textStream("sdf")],
  ["dcd", binaryStream("dcd")],
  [
    "cube",
    {
      payload: "text",
      requiresAtoms: false,
      open: (content) => new SingleFrameReader(readCube(content)),
    },
  ],
  [
    "chgcar",
    {
      payload: "text",
      requiresAtoms: false,
      open: (content) => new SingleFrameReader(readChgcar(content)),
    },
  ],
  ["gro", { payload: "text", open: (content) => new GroReader(content) }],
  ["mol2", { payload: "text", open: (content) => new Mol2Reader(content) }],
  [
    "poscar",
    { payload: "text", open: (content) => new VaspPoscarReader(content) },
  ],
  [
    "prmtop",
    {
      payload: "text",
      open: (content) => new SingleFrameReader(readAmberTopology(content)),
    },
  ],
  [
    "inpcrd",
    {
      payload: "text",
      open: (content) => new SingleFrameReader(readAmberRestart(content)),
    },
  ],
  ["trr", binaryStream("trr")],
  ["xtc", binaryStream("xtc")],
];

/** Write a prepared copy: column changes invalidate the source's borrows. */
function withCopy(
  prepare: (copy: Frame) => void,
  write: (frame: Frame) => string,
): FormatWriter["write"] {
  return (frame) => {
    const copy = frameWithBox(frame, frame.box);
    try {
      prepare(copy);
      return write(copy);
    } finally {
      copy.free();
    }
  };
}

/**
 * The molrs writers that spell species need `element` symbols even when
 * chemistry produced only `atomic_number`.
 */
function fillMissingSymbols(frame: Frame): void {
  if (frame.has("atoms") && frame.get("atoms").has("atomic_number")) {
    fillSymbols(frame);
  }
}

/** XSF writes atomic numbers. */
function fillMissingNumbers(frame: Frame): void {
  if (frame.has("atoms") && !frame.get("atoms").has("atomic_number")) {
    normalizeAtomElements(frame);
  }
}

/** Extended XYZ takes periodicity from metadata. */
function prepareXyz(frame: Frame): void {
  fillMissingSymbols(frame);
  const pbc = frame.box?.pbc();
  if (pbc) frame.setMeta("pbc", pbc);
  // The XYZ reader treats quoted, space-separated values as vectors.
  // Use the compact Hermann–Mauguin spelling (e.g. P1 for P 1).
  const group = frame.getMeta("space_group");
  if (typeof group === "string") {
    frame.setMeta("space_group", group.replace(/\s+/g, ""));
  }
  fillBlankTokens(frame);
}

/**
 * XYZ and LAMMPS dump require one token per field. Keep the nonblank values
 * of optional columns (e.g. PDB altloc and icode) and write "." for the rest.
 */
function fillBlankTokens(frame: Frame): void {
  if (!frame.has("atoms")) return;
  const atoms = frame.get("atoms");
  for (const key of atoms.keys()) {
    if (key === "element" || atoms.dtype(key) !== DType.String) continue;
    const values = atoms.copy(key) as string[];
    if (!values.some((value) => !value.trim())) continue;
    atoms.set(
      key,
      values.map((value) => (value.trim() ? value : ".")),
      atoms.shape(key),
    );
  }
}

/** MolRS writes restricted triclinic bounds, with lattice vectors as columns. */
function checkDumpBox(frame: Frame): void {
  const box = frame.box;
  if (!box) return; // The native writer reports a missing box.
  const matrix = box.h();
  try {
    const h = matrix.toCopy();
    if (
      h[0] <= 0 ||
      h[4] <= 0 ||
      h[8] <= 0 ||
      [h[3], h[6], h[7]].some((value) => Math.abs(value) > CELL_TILT_EPS)
    ) {
      throw new Error(
        "LAMMPS dump requires a restricted triclinic or axis-aligned box. Use XYZ to preserve the cell orientation.",
      );
    }
  } finally {
    matrix.free();
    box.free();
  }
}

const BUILTIN_WRITERS: ReadonlyArray<readonly [string, FormatWriter]> = [
  [
    "pdb",
    { write: withCopy(fillMissingSymbols, writePdb), mime: "chemical/x-pdb" },
  ],
  ["xyz", { write: withCopy(prepareXyz, writeXyz), mime: "chemical/x-xyz" }],
  [
    "cif",
    { write: withCopy(fillMissingSymbols, writeCif), mime: "chemical/x-cif" },
  ],
  ["xsf", { write: withCopy(fillMissingNumbers, writeXsf) }],
  ["lammps", { write: (frame) => writeLammpsData(frame) }],
  [
    "lammps-dump",
    {
      write: withCopy(
        (copy) => {
          checkDumpBox(copy);
          fillBlankTokens(copy);
        },
        (frame) => writeLammpsDump(frame),
      ),
    },
  ],
  ["dcd", { write: (frame) => writeDcd(frame) }],
  ["cube", { write: (frame) => writeCube(frame) }],
  [
    "gro",
    { write: withCopy(fillMissingSymbols, writeGro), mime: "chemical/x-gro" },
  ],
  ["mol2", { write: (frame) => writeMol2(frame), mime: "chemical/x-mol2" }],
  ["poscar", { write: withCopy(fillMissingSymbols, writePoscar) }],
  ["trr", { write: (frame) => writeTrr(frame) }],
  ["xtc", { write: (frame) => writeXtc(frame) }],
];

for (const [format, reader] of BUILTIN_READERS) {
  registerFormatReader(describeFormat(format), reader);
}
for (const [format, writer] of BUILTIN_WRITERS) {
  registerFormatWriter(format, writer);
}
