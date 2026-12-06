import type { Frame } from "@molcrafts/molvis-core/molrs";
import type { SceneIndex } from "../scene_index";
import { buildFrameFromScene } from "../scene_sync";
import { logger } from "../utils/logger";
import "./builtin_formats";
import { formatWriter, type WriteFrameOptions } from "./format_writers";
import {
  describeFormat,
  type FileFormat,
  inferFormatFromFilename,
  listFileFormats,
} from "./formats";

export {
  type FormatWriter,
  registerFormatWriter,
  type WriteFrameOptions,
} from "./format_writers";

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

  const ext = defaultExtensionForFormat(format);
  if (!filename.toLowerCase().endsWith(`.${ext}`)) {
    filename = `${filename}.${ext}`;
  }

  const size =
    typeof content === "string" ? content.length : content.byteLength;
  logger.info(`[writer] Wrote ${format} frame (${size} bytes)`);

  return { content, mime: mimeForFormat(format), suggestedName: filename };
}
