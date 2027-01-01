import type { Molvis } from "@molcrafts/molvis-stage";
import { loadFileContent, loadMrecSource } from "@molcrafts/molvis-stage/io";
import {
  describeFormat,
  type FileFormat,
  inferFormatFromFilename,
  isBinaryFormat,
  isMrecZipPath,
  listFileFormats,
} from "@molcrafts/molvis-stage/io/formats";
import type { MolvisViewerSource } from "./element";

/** Ids and extensions of the formats registered now, plugin formats included. */
function formatNames(): Map<string, FileFormat> {
  const formats = new Map<string, FileFormat>();
  for (const { format, extensions } of listFileFormats()) {
    formats.set(format, format);
    for (const extension of extensions) formats.set(extension, format);
  }
  return formats;
}

function resolveFormat(
  value: string | undefined,
  filename: string,
): FileFormat {
  if (value) {
    const formats = formatNames();
    const format = formats.get(value.toLowerCase());
    if (format) return format;
    throw new Error(
      `Unsupported molecular format "${value}". Expected one of ${[...formats.keys()].join(", ")}.`,
    );
  }

  const inferred = inferFormatFromFilename(filename);
  if (inferred) return inferred;
  throw new Error(
    `Unable to infer a molecular format from "${filename}". Add format explicitly.`,
  );
}

function filenameFromUrl(url: URL): string {
  const name = url.pathname.split("/").pop() || "remote-structure";
  try {
    return decodeURIComponent(name);
  } catch {
    // A literal percent sign can make the whole segment undecodable.
    return name;
  }
}

type ResolvedSource =
  | { filename: string; format: FileFormat; content: string | Uint8Array }
  | { filename: string; zip: Blob };

export async function resolveSource(
  options: MolvisViewerSource,
  signal: AbortSignal,
  baseURI?: string,
): Promise<ResolvedSource> {
  if (!options.src) {
    const format = resolveFormat(options.format, "inline source");
    return {
      content: options.content ?? "",
      filename: `inline.${describeFormat(format).extensions[0]}`,
      format,
    };
  }

  const url = new URL(options.src, baseURI);
  const filename = filenameFromUrl(url);
  const format =
    !options.format && isMrecZipPath(filename)
      ? null
      : resolveFormat(options.format, filename);
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(
      `Failed to load ${options.src}: HTTP ${response.status} ${response.statusText}.`,
    );
  }
  const source: ResolvedSource = format
    ? {
        filename,
        format,
        content: isBinaryFormat(format)
          ? new Uint8Array(await response.arrayBuffer())
          : await response.text(),
      }
    : { filename, zip: await response.blob() };
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
  return source;
}

export async function loadResolvedSource(
  app: Molvis,
  source: ResolvedSource,
): Promise<void> {
  if ("zip" in source) {
    return loadMrecSource(
      app,
      { kind: "zip", blob: source.zip },
      source.filename,
    );
  }
  const content =
    typeof source.content === "string"
      ? source.content
      : new Uint8Array(source.content);
  await loadFileContent(app, content, source.filename, source.format);
}
