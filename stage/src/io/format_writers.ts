/**
 * Writer registry: the serializer each exportable {@link FileFormat} writes
 * with. Built-in writers register through {@link registerFormatWriter} in
 * `builtin_formats.ts`; `writer.ts` looks them up at export time.
 */

import type { Frame } from "@molcrafts/molvis-core/molrs";
import { describeFormat, type FileFormat } from "./formats";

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

/**
 * Serializes a frame. Returns a string for a `"text"` descriptor payload and
 * bytes for a `"binary"` one. The frame is read-only.
 */
export interface FormatWriter {
  write(frame: Frame, options: WriteFrameOptions): string | Uint8Array;
  /**
   * Download MIME type. Defaults to `text/plain` for text formats and
   * `application/octet-stream` for binary ones.
   */
  readonly mime?: string;
}

const writers = new Map<FileFormat, FormatWriter>();

/**
 * Register the writer of a registered format. The format's descriptor
 * supplies its label, extension and payload.
 *
 * @returns a disposer that removes the writer again.
 * @throws when `format` has no descriptor or already has a writer.
 */
export function registerFormatWriter(
  format: FileFormat,
  writer: FormatWriter,
): () => void {
  describeFormat(format);
  if (writers.has(format)) {
    throw new Error(`File format "${format}" already has a writer.`);
  }
  writers.set(format, writer);
  return () => {
    if (writers.get(format) === writer) writers.delete(format);
  };
}

/** The writer registered for `format`, if any. */
export function formatWriter(format: FileFormat): FormatWriter | undefined {
  return writers.get(format);
}
