import type { Frame } from "@molcrafts/molvis-core/molrs";
import { frameWithBox } from "../pipeline/draw_box";
import type { SceneIndex } from "../scene_index";
import { buildFrameFromScene } from "../scene_sync";
import type { Trajectory } from "../system/trajectory";
import { logger } from "../utils/logger";
import { yieldToUi } from "../utils/yield_ui";
import "./builtin_formats";
import { formatWriter, type WriteFrameOptions } from "./format_writers";
import {
  describeFormat,
  type FileFormat,
  inferFormatFromFilename,
  listFileFormats,
} from "./formats";
import { toIoError } from "./load_error";

export {
  type FormatWriter,
  registerFormatWriter,
  type WriteFrameOptions,
} from "./format_writers";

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

/** The formats with a registered writer, in format-registry order. */
export function writableFormats(): FileFormat[] {
  return listFileFormats()
    .map((d) => d.format)
    .filter((format) => formatWriter(format) !== undefined);
}

/** Whether `format` can be exported (a writer is registered for it). */
export function isWritableFormat(format: string): boolean {
  return writableFormats().includes(format);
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
    listFileFormats().find((d) => d.format === format)?.extensions[0] ?? "txt"
  );
}

/**
 * Download MIME type for a serialized format: the writer's own, else
 * `application/octet-stream` for binary formats and `text/plain` for text.
 */
export function mimeForFormat(format: string): string {
  const mime = formatWriter(format)?.mime;
  if (mime) return mime;
  const desc = listFileFormats().find((d) => d.format === format);
  return desc?.payload === "binary" ? "application/octet-stream" : "text/plain";
}

/**
 * Serialize a frame through the registered writer of the requested format.
 *
 * Text formats return a string; binary formats (DCD/TRR/XTC) return a
 * `Uint8Array`. The format is taken from `options.format`, else inferred
 * from `options.filename`, else defaults to PDB. Throws when the resolved
 * format has no writer (e.g. SDF, CHGCAR) — those are read-only.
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

  const content = serializeFrame(frame, format, options);
  const ext = defaultExtensionForFormat(format);
  if (!filename.toLowerCase().endsWith(`.${ext}`)) {
    filename = `${filename}.${ext}`;
  }

  const size =
    typeof content === "string" ? content.length : content.byteLength;
  logger.info(`[writer] Wrote ${format} frame (${size} bytes)`);

  return { content, mime: mimeForFormat(format), suggestedName: filename };
}

function serializeFrame(
  frame: Frame,
  format: FileFormat,
  options: WriteFrameOptions,
): string | Uint8Array {
  const writer = isWritableFormat(format) ? formatWriter(format) : undefined;
  if (!writer) {
    throw new Error(
      `Format "${format}" is not writable — no writer is registered for it. ` +
        `Writable formats: ${writableFormats().join(", ")}.`,
    );
  }
  let content: string | Uint8Array;
  try {
    content = writer.write(frame, options);
  } catch (e) {
    logger.error(`[writer] Error writing ${format} frame:`, e);
    throw e;
  }
  const payload = describeFormat(format).payload;
  if ((typeof content === "string") !== (payload === "text")) {
    throw new Error(
      `${format} writer returned ${typeof content === "string" ? "text" : "bytes"} for a ${payload} format.`,
    );
  }
  return content;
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
      const box = trajectory.boxOverride(i);
      const framed = box && frameWithBox(frame, box.clone());
      let text: string | Uint8Array;
      try {
        text = serializeFrame(framed ?? frame, format, { format, filename });
      } finally {
        framed?.free();
      }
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
