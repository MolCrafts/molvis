import type { MolvisApp } from "../../app";
import { type LoadMode, loadFileContent } from "../../io";
import {
  describeFormat,
  type FileFormat,
  inferFormatFromFilename,
  isMrecZipPath,
  isStlPath,
  listFileFormats,
  mrecStoreRootPath,
} from "../../io/formats";
import {
  exportFrame,
  isWritableFormat,
  writableFormats,
} from "../../io/writer";
import { ParamError } from "../../pipeline/param_schema";
import { BinaryResult, type CommandSpec } from "../registry";

const LOAD_MODES: readonly LoadMode[] = ["replace", "augment", "extend"];

/**
 * The format a load reads `filename` as: `format` when given (it must be a
 * registry format), else the one its name implies. STL and mrec stores have
 * their own doors and are refused here.
 */
function loadFormat(filename: string, format: string | null): FileFormat {
  if (isStlPath(filename)) {
    throw new ParamError([
      "filename: STL is view geometry; send it with scene.add_mesh_overlay",
    ]);
  }
  if (mrecStoreRootPath(filename) !== undefined || isMrecZipPath(filename)) {
    throw new ParamError([
      "filename: mrec stores are not loaded through scene.load_file",
    ]);
  }
  if (format !== null) {
    const known = listFileFormats().map((d) => d.format);
    if (!known.includes(format)) {
      throw new ParamError([
        `format: unknown format '${format}'; one of ${known.join(", ")}`,
      ]);
    }
    return format;
  }
  const inferred = inferFormatFromFilename(filename);
  if (!inferred) {
    throw new ParamError([
      `format: cannot infer a format from '${filename}'; pass format`,
    ]);
  }
  return inferred;
}

/**
 * The file body in the shape `loadFileContent` reads for `format`: a string
 * for text formats, bytes for binary ones. Text formats also accept their
 * UTF-8 bytes as buffer 0, so a large file need not travel as a JSON string.
 */
function loadContent(
  format: FileFormat,
  text: string | null,
  buffers: readonly DataView[],
): string | Uint8Array {
  const view = buffers[0];
  if ((text === null) === (view === undefined)) {
    throw new ParamError([
      "text: give the file as text or as buffer 0, exactly one of them",
    ]);
  }
  const binary = describeFormat(format).payload === "binary";
  if (text !== null) {
    if (binary) {
      throw new ParamError([
        `text: ${format} is a binary format; send its bytes as buffer 0`,
      ]);
    }
    return text;
  }
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  return binary ? bytes : new TextDecoder().decode(bytes);
}

function atomCount(app: MolvisApp): number {
  const frame = app.system.frame;
  return frame?.has("atoms") ? frame.get("atoms").nRows : 0;
}

export const IO_COMMANDS: readonly CommandSpec[] = [
  {
    // A replace ends the undo history (replaceScene clears it), so a load
    // is not itself undoable.
    name: "scene.load_file",
    title: "Load file",
    description:
      "Load a structure or trajectory file, as text or as bytes in buffer 0, the way a drop does",
    params: {
      filename: {
        kind: "string",
        label: "Filename",
        description: "File name; its extension picks the format",
        default: "",
        required: true,
      },
      format: {
        kind: "string",
        label: "Format",
        description: "Reader format; null infers it from filename",
        default: null,
        nullable: true,
      },
      mode: {
        kind: "enum",
        label: "Mode",
        description:
          "replace clears the scene, augment adds a source, extend concatenates",
        options: LOAD_MODES,
        default: "replace",
      },
      text: {
        kind: "string",
        label: "Text",
        description: "File text; null when the content is buffer 0",
        default: null,
        nullable: true,
        multiline: true,
      },
    },
    run: async (app, p, buffers) => {
      const filename = p.filename as string;
      if (filename === "") {
        throw new ParamError(["filename: must be non-empty"]);
      }
      const format = loadFormat(filename, p.format as string | null);
      const content = loadContent(format, p.text as string | null, buffers);
      await loadFileContent(app, content, filename, format, p.mode as LoadMode);
      return {
        success: true,
        format,
        frames: app.system.trajectory.indexedLength,
        atoms: atomCount(app),
      };
    },
  },
  {
    name: "scene.export",
    title: "Export scene",
    description:
      "Write the staged scene in a file format: text formats as text, binary ones as buffer 0",
    params: {
      format: {
        kind: "string",
        label: "Format",
        description:
          "A writable format: a built-in such as pdb or xyz, or one a plugin registered",
        default: "pdb",
        required: true,
      },
    },
    run: (app, p) => {
      const format = p.format as string;
      if (!isWritableFormat(format)) {
        throw new ParamError([
          `format: '${format}' has no writer; one of ${writableFormats().join(", ")}`,
        ]);
      }
      // The source frame carries the loaded file's other atom columns and
      // its box into the written file, as scene.export_frame does.
      const payload = exportFrame(app.world.sceneIndex, {
        format,
        sourceFrame: app.frame ?? undefined,
      });
      const reply = {
        format,
        filename: payload.suggestedName,
        mime: payload.mime,
      };
      if (typeof payload.content === "string") {
        return { ...reply, text: payload.content };
      }
      const bytes = payload.content;
      return new BinaryResult(reply, [
        bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer,
      ]);
    },
  },
];
