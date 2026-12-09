/**
 * Registers the molrs readers and writers of the built-in formats through
 * the same calls a plugin uses (`registerFormatReader`,
 * `registerFormatWriter`). Imported for its side effect by `reader.ts` and
 * `writer.ts`; listed in `stage/package.json` `sideEffects`.
 */

import {
  CifReader,
  Frame,
  fillSymbols,
  GroReader,
  Mol2Reader,
  readChgcar,
  readCube,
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
  writeXtc,
  writeXyz,
} from "@molcrafts/molvis-core/molrs";
import type { StreamFormat } from "../transport/trajectory_worker/protocol";
import {
  type MolrsTrajStream,
  makeStream,
  takeFrameOffsets,
  writeStreamInput,
} from "../transport/trajectory_worker/streams";
import {
  type FormatReader,
  type MultiFrameReader,
  registerFormatReader,
  SingleFrameReader,
} from "./format_readers";
import { type FormatWriter, registerFormatWriter } from "./format_writers";
import { describeFormat } from "./formats";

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
      // DCD decodes against the header the indexer saw; text formats and
      // XTC / TRR report an empty state.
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
    writeStreamInput(
      this.parser,
      this.bytes.subarray(pos.byteOffset, pos.byteOffset + pos.byteLen),
    );
    return this.parser.parseRangeInInput(0, pos.byteLen);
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

const BUILTIN_READERS: ReadonlyArray<readonly [string, FormatReader]> = [
  ["pdb", textStream("pdb")],
  ["xyz", textStream("xyz")],
  ["cif", { payload: "text", open: (content) => new CifReader(content) }],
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
  ["trr", binaryStream("trr")],
  ["xtc", binaryStream("xtc")],
];

/**
 * Wrap a molrs writer that spells species: it needs `element` symbols even
 * when chemistry produced only `atomic_number`. Symbols are filled on an
 * owned copy, because `fillSymbols` invalidates the source's block borrows.
 */
function withSymbols(write: (frame: Frame) => string): FormatWriter["write"] {
  return (frame) => {
    if (!frame.has("atoms") || !frame.get("atoms").has("atomic_number")) {
      return write(frame);
    }
    const prepared = new Frame();
    try {
      for (const key of frame.keys()) prepared.set(key, frame.get(key));
      for (const key of frame.metaKeys()) {
        const value = frame.getMeta(key);
        if (value !== undefined) prepared.setMeta(key, value);
      }
      prepared.box = frame.box;
      fillSymbols(prepared);
      return write(prepared);
    } finally {
      prepared.free();
    }
  };
}

const BUILTIN_WRITERS: ReadonlyArray<readonly [string, FormatWriter]> = [
  ["pdb", { write: withSymbols(writePdb), mime: "chemical/x-pdb" }],
  ["xyz", { write: withSymbols(writeXyz), mime: "chemical/x-xyz" }],
  ["cif", { write: withSymbols(writeCif), mime: "chemical/x-cif" }],
  ["lammps", { write: (frame) => writeLammpsData(frame) }],
  ["lammps-dump", { write: (frame) => writeLammpsDump(frame) }],
  ["dcd", { write: (frame) => writeDcd(frame) }],
  ["cube", { write: (frame) => writeCube(frame) }],
  ["gro", { write: withSymbols(writeGro), mime: "chemical/x-gro" }],
  ["mol2", { write: (frame) => writeMol2(frame), mime: "chemical/x-mol2" }],
  ["poscar", { write: withSymbols(writePoscar) }],
  ["trr", { write: (frame) => writeTrr(frame) }],
  ["xtc", { write: (frame) => writeXtc(frame) }],
];

for (const [format, reader] of BUILTIN_READERS) {
  registerFormatReader(describeFormat(format), reader);
}
for (const [format, writer] of BUILTIN_WRITERS) {
  registerFormatWriter(format, writer);
}
