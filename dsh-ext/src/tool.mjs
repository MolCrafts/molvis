/**
 * `molvis_open`: the agent shows the user a structure in MolVis.
 *
 * The tool does not draw and does not read the file. It checks that MolVis
 * has a reader for the suffix and returns the path; the browser half's tool
 * row then asks DSH to open that file, and DSH's document preview picks the
 * MolVis renderer for it.
 */
import { FORMATS } from "./formats.mjs";

export const TOOL_NAME = "molvis_open";

const SUFFIXES = Object.values(FORMATS).flat();

const output = {
  schema: {
    type: "object",
    properties: {
      text: { type: "string" },
      meta: { type: "object", additionalProperties: true },
    },
    required: ["text", "meta"],
    additionalProperties: false,
  },
  render: (_args, value) => [{ type: "text", text: value.text }],
  presentationMeta: (_args, value) => value.meta,
};

/** The MolVis format a path's suffix names, if any. */
export function formatOf(path) {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  if (dot === -1) return undefined;
  const suffix = name.slice(dot + 1).toLowerCase();
  return Object.keys(FORMATS).find((format) =>
    FORMATS[format].includes(suffix),
  );
}

export const molvisOpenTool = {
  name: TOOL_NAME,
  description: `Show the user a molecular structure or trajectory file in the MolVis 3D viewer, in the right sidebar of their session. Use it when the user should look at a structure; it returns no structural data to you. The file must already exist. Supported suffixes: ${SUFFIXES.map((suffix) => `.${suffix}`).join(", ")}.`,
  parameters: {
    type: "object",
    properties: {
      file: {
        type: "string",
        description:
          "Path of the structure or trajectory file, absolute or relative to the session's working directory.",
      },
    },
    required: ["file"],
    additionalProperties: false,
  },
  output,
  async execute(args) {
    const file =
      args !== null && typeof args === "object" && typeof args.file === "string"
        ? args.file.trim()
        : "";
    if (file === "") throw new Error("molvis_open needs a file path");
    const format = formatOf(file);
    if (format === undefined) {
      throw new Error(
        `molvis_open cannot show ${file}: MolVis reads ${SUFFIXES.map((suffix) => `.${suffix}`).join(", ")}`,
      );
    }
    return {
      text: `Asked the user's sidebar to open ${file} in MolVis (${format}). The file itself was not read or checked here.`,
      meta: { path: file, format },
    };
  },
};
