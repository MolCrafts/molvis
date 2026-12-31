import {
  type Box,
  type Frame,
  fillSymbols,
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
import type { SceneIndex } from "../scene_index";
import { buildFrameFromScene } from "../scene_sync";
import type { Trajectory } from "../system/trajectory";
import { DType } from "../utils/dtype";
import { logger } from "../utils/logger";
import { yieldToUi } from "../utils/yield_ui";
import { CELL_TILT_EPS } from "./box_lammps";
import {
  FILE_FORMAT_REGISTRY,
  type FileFormat,
  inferFormatFromFilename,
} from "./formats";
import { toIoError } from "./load_error";
import { normalizeAtomElements } from "./normalize_coords";

/**
 * Formats molvis can export — exactly the registry entries whose `writable`
 * flag is set, i.e. every format molrs (via WASM) has a writer for. Text
 * formats serialize to a string; binary trajectory formats (DCD/TRR/XTC)
 * serialize to a `Uint8Array`.
 */
export type ExportFormat = FileFormat;

export interface WriteFrameOptions {
  format?: string;
  filename?: string;
  /**
   * Source frame whose non-coordinate atom columns (charge, mol_id, residue
   * fields, ...) ride into the export. Without it the written file carries
   * only what the scene itself stages (x/y/z/element + bond topology) — the
   * whitelist drop this option exists to close. The frame is read-only here.
   */
  sourceFrame?: Frame;
}

export interface WriteTrajectoryOptions {
  /** XYZ (default) or LAMMPS dump. Inferred from filename when omitted. */
  format?: string;
  filename?: string;
  /** Zero-based inclusive bounds. Defaults to the whole trajectory. */
  first?: number;
  last?: number;
  /** Visit every nth frame starting at first (default 1). */
  stride?: number;
  signal?: AbortSignal;
}

export interface ExportPayload {
  /** String for text formats, raw bytes for binary formats (DCD/TRR/XTC). */
  content: string | Uint8Array;
  mime: string;
  suggestedName: string;
}

/**
 * The molrs writer of every writable format: text formats serialize to a
 * string, binary trajectory formats to bytes.
 */
export const MOLRS_WRITERS: Partial<
  Record<FileFormat, (frame: Frame) => string | Uint8Array>
> = {
  pdb: writePdb,
  xyz: writeXyz,
  cif: writeCif,
  xsf: writeXsf,
  lammps: writeLammpsData,
  "lammps-dump": (frame) => writeLammpsDump(frame),
  dcd: writeDcd,
  cube: writeCube,
  gro: writeGro,
  mol2: writeMol2,
  poscar: writePoscar,
  trr: writeTrr,
  xtc: writeXtc,
};

/** The formats with a molrs writer, in registry order. */
export function writableFormats(): FileFormat[] {
  return FILE_FORMAT_REGISTRY.filter((d) => d.writable).map((d) => d.format);
}

/** Whether `format` can be exported (molrs has a writer for it). */
export function isWritableFormat(format: string): format is FileFormat {
  return FILE_FORMAT_REGISTRY.some((d) => d.format === format && d.writable);
}

/**
 * Build an export payload from the current staged scene state without
 * mutating save-state flags.
 */
export function exportFrame(
  sceneIndex: SceneIndex,
  options: WriteFrameOptions,
): ExportPayload {
  const frame = buildFrameFromScene(sceneIndex, {
    markSaved: false,
    sourceFrame: options.sourceFrame,
  });
  return writeFrame(frame, options);
}

/** Preferred filename extension for a format (its first registry extension). */
export function defaultExtensionForFormat(format: string): string {
  return (
    FILE_FORMAT_REGISTRY.find((d) => d.format === format)?.extensions[0] ??
    "txt"
  );
}

const MIME_BY_FORMAT: Partial<Record<FileFormat, string>> = {
  pdb: "chemical/x-pdb",
  xyz: "chemical/x-xyz",
  cif: "chemical/x-cif",
  mol2: "chemical/x-mol2",
  gro: "chemical/x-gro",
};

/** Download MIME type for a serialized format. */
export function mimeForFormat(format: string): string {
  const desc = FILE_FORMAT_REGISTRY.find((d) => d.format === format);
  if (desc?.payload === "binary") return "application/octet-stream";
  return MIME_BY_FORMAT[format as FileFormat] ?? "text/plain";
}

/**
 * Serialize a frame in the requested format via the molrs WASM writer.
 *
 * Text formats (PDB/XYZ/CIF/XSF/Cube/GRO/mol2/POSCAR/LAMMPS) return a string;
 * binary trajectory formats (DCD/TRR/XTC) return a `Uint8Array`. The format
 * is taken from `options.format`, else inferred from `options.filename`, else
 * defaults to PDB. Throws when the resolved format has no molrs writer (e.g.
 * SDF, CHGCAR) — those are read-only.
 */
export function writeFrame(
  frame: Frame,
  options: WriteFrameOptions,
): ExportPayload {
  let filename = options.filename || "structure";
  let format = options.format;
  if (!format && filename) {
    format = inferFormatFromFilename(filename) ?? undefined;
  }
  if (!format) format = "pdb";

  if (!isWritableFormat(format)) {
    throw new Error(
      `Format "${format}" is not writable — molrs has no writer for it. ` +
        `Writable formats: ${writableFormats().join(", ")}.`,
    );
  }

  const content = serializeFrame(frame, format);
  const ext = defaultExtensionForFormat(format);
  if (!filename.toLowerCase().endsWith(`.${ext}`)) {
    filename = `${filename}.${ext}`;
  }

  const size =
    typeof content === "string" ? content.length : content.byteLength;
  logger.info(`[writer] Wrote ${format} frame (${size} bytes)`);

  return { content, mime: mimeForFormat(format), suggestedName: filename };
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

function serializeFrame(
  frame: Frame,
  format: FileFormat,
  boxOverride?: Box,
): string | Uint8Array {
  const write = MOLRS_WRITERS[format];
  if (!write) {
    throw new Error(
      `Format "${format}" is writable but has no molrs writer wired up.`,
    );
  }
  // XSF uses atomic numbers. Writers that spell species need symbols.
  // Convert an owned copy because species conversion invalidates block borrows.
  let prepared: Frame | undefined;
  try {
    const atoms = frame.has("atoms") ? frame.get("atoms") : undefined;
    const hasNumbers = atoms?.has("atomic_number");
    const needsNumbers = format === "xsf" && atoms && !hasNumbers;
    const needsSymbols =
      hasNumbers && ["pdb", "xyz", "cif", "gro", "poscar"].includes(format);
    if (needsNumbers || needsSymbols || boxOverride || format === "xyz") {
      const box = boxOverride?.clone() ?? frame.box;
      // Extended XYZ takes pbc from metadata. Capture the actual flags
      // before frameWithBox takes ownership of the box.
      const pbc = format === "xyz" ? box?.pbc() : undefined;
      prepared = frameWithBox(frame, box);
      if (needsNumbers) normalizeAtomElements(prepared);
      else if (needsSymbols) fillSymbols(prepared);
      if (format === "xyz") {
        if (pbc) prepared.setMeta("pbc", pbc);
        // The XYZ reader treats quoted, space-separated values as vectors.
        // Use the compact Hermann–Mauguin spelling (e.g. P1 for P 1).
        const group = prepared.getMeta("space_group");
        if (typeof group === "string") {
          prepared.setMeta("space_group", group.replace(/\s+/g, ""));
        }
      }
    }
    if (format === "lammps-dump") checkDumpBox(prepared ?? frame);
    if ((format === "xyz" || format === "lammps-dump") && atoms) {
      // Both formats require one token per field. Preserve nonblank values in
      // optional columns (e.g. PDB altloc and icode) on an owned copy only.
      for (const key of atoms.keys()) {
        if (key === "element" || atoms.dtype(key) !== DType.String) continue;
        const values = atoms.copy(key) as string[];
        if (!values.some((value) => !value.trim())) continue;
        prepared ??= frameWithBox(frame, frame.box);
        prepared.get("atoms").set(
          key,
          values.map((value) => (value.trim() ? value : ".")),
          atoms.shape(key),
        );
      }
    }
    return write(prepared ?? frame);
  } catch (e) {
    logger.error(`[writer] Error writing ${format} frame via WASM:`, e);
    throw e;
  } finally {
    prepared?.free();
  }
}

/**
 * Serialize a complete trajectory or an inclusive range without moving the
 * playhead. Fetch one frame at a time and return the text only on success.
 */
export async function writeTrajectory(
  trajectory: Trajectory,
  options: WriteTrajectoryOptions = {},
): Promise<ExportPayload & { content: string }> {
  const { signal, filename = "trajectory" } = options;
  signal?.throwIfAborted();
  const length = trajectory.requireCompleteLength("trajectory export");
  if (length === 0) throw new Error("Cannot export an empty trajectory");
  const { first = 0, last = length - 1, stride = 1 } = options;
  if (
    !Number.isInteger(first) ||
    !Number.isInteger(last) ||
    first < 0 ||
    last < first ||
    last >= length
  ) {
    throw new RangeError(
      `Invalid frame range [${first}, ${last}]: expected integer indices 0 <= first <= last < ${length}`,
    );
  }
  if (!Number.isInteger(stride) || stride < 1) {
    throw new RangeError(`Frame stride must be an integer >= 1, got ${stride}`);
  }

  const inferred = inferFormatFromFilename(filename);
  const format = options.format ?? inferred ?? "xyz";
  if (format !== "xyz" && format !== "lammps-dump") {
    throw new Error(
      `Cannot export a trajectory as "${format}". Use "xyz" or "lammps-dump".`,
    );
  }

  const chunks: string[] = [];
  for (let i = first; i <= last; i += stride) {
    // Eager and cached reads resolve in microtasks. Let cancellation events run.
    if (i !== first) await yieldToUi();
    signal?.throwIfAborted();
    try {
      const frame = await trajectory.frame(i);
      signal?.throwIfAborted();
      const text = serializeFrame(frame, format, trajectory.boxOverride(i));
      if (typeof text !== "string") throw new Error("Expected text output");
      chunks.push(text);
    } catch (error) {
      signal?.throwIfAborted();
      throw toIoError(error, `Cannot export ${format} frame ${i}`);
    }
  }
  return {
    content: chunks.join(""),
    mime: mimeForFormat(format),
    suggestedName:
      inferred === format
        ? filename
        : `${filename}.${defaultExtensionForFormat(format)}`,
  };
}
