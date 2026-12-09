/**
 * Reader registry: the parser each readable {@link FileFormat} opens with.
 *
 * {@link registerFormatReader} is the one call that adds a whole readable
 * format — descriptor plus reader. Built-in formats register through it in
 * `builtin_formats.ts`; `reader.ts` looks readers up here at load time.
 */

import type { Frame } from "@molcrafts/molvis-core/molrs";
import { isStreamFormat } from "../transport/trajectory_worker/streams";
import {
  describeFormat,
  type FileFormat,
  type FileFormatDescriptor,
  listFileFormats,
  registerFileFormat,
} from "./formats";

/** The per-file reader surface (molrs `CifReader`, `GroReader`, …). */
export interface MultiFrameReader {
  len(): number;
  /** The frame at `index`; ownership passes to the caller. */
  readFrame(index: number): Frame | undefined;
  free(): void;
}

interface ReaderOptions {
  /**
   * Whether every frame must carry atoms. Defaults to `true`, so a parser
   * that silently returns an empty frame fails with format context.
   * Volumetric and coordinate-only trajectory formats set `false`.
   */
  readonly requiresAtoms?: boolean;
}

/**
 * Opens one file's content. `payload` must equal the descriptor's: text
 * readers receive a string, binary readers the raw bytes.
 */
export type FormatReader =
  | (ReaderOptions & {
      readonly payload: "text";
      open(content: string): MultiFrameReader;
    })
  | (ReaderOptions & {
      readonly payload: "binary";
      open(content: Uint8Array): MultiFrameReader;
    });

/** A single-frame file already read into its one `Frame`. */
export class SingleFrameReader implements MultiFrameReader {
  constructor(private frame: Frame | null) {}

  len(): number {
    return 1;
  }

  /** Hands the frame over once; the trajectory cache owns it from then on. */
  readFrame(index: number): Frame | undefined {
    if (index !== 0 || !this.frame) return undefined;
    const frame = this.frame;
    this.frame = null;
    return frame;
  }

  free(): void {
    this.frame?.free();
    this.frame = null;
  }
}

const readers = new Map<FileFormat, FormatReader>();

/**
 * Register a readable format: its descriptor (extensions, payload, ingest
 * kind) and the reader that opens its files. A descriptor that is already
 * registered as this exact object only gains the reader.
 *
 * Plugin formats are eager-only: the streaming worker runs molrs streams
 * alone, so a non-`"eager-only"` descriptor is refused unless the worker
 * has a stream for its id.
 *
 * @returns a disposer that removes the reader and any descriptor this call
 *   registered.
 * @throws on a duplicate id or reader, a payload mismatch, or an
 *   unsupported streaming capability.
 */
export function registerFormatReader(
  descriptor: FileFormatDescriptor,
  reader: FormatReader,
): () => void {
  const id = descriptor.format;
  if (reader.payload !== descriptor.payload) {
    throw new Error(
      `File format "${id}": reader payload "${reader.payload}" differs from descriptor payload "${descriptor.payload}".`,
    );
  }
  if (descriptor.streaming !== "eager-only" && !isStreamFormat(id)) {
    throw new Error(
      `File format "${id}": streaming "${descriptor.streaming}" needs a molrs worker stream; register it as "eager-only".`,
    );
  }
  if (readers.has(id)) {
    throw new Error(`File format "${id}" already has a reader.`);
  }
  const ownsDescriptor = !listFileFormats().includes(descriptor);
  const dropDescriptor = ownsDescriptor
    ? registerFileFormat(descriptor)
    : undefined;
  readers.set(id, reader);
  return () => {
    if (readers.get(id) === reader) readers.delete(id);
    dropDescriptor?.();
  };
}

/** The reader registered for `format`. Throws when there is none. */
export function formatReader(format: FileFormat): FormatReader {
  const reader = readers.get(format);
  if (!reader) {
    const known = listFileFormats().some((d) => d.format === format);
    throw new Error(
      known
        ? `${describeFormat(format).label} (${format}) has no registered reader.`
        : `No reader registered for format "${format}".`,
    );
  }
  return reader;
}
