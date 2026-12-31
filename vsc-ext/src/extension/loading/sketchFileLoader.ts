import type * as vscode from "vscode";
import type { FileFormat } from "../../protocol";
import { FileRangeReader } from "./fileRangeReader";
import { getDisplayName } from "./pathUtils";
import { FILE_TYPE_DIRECTORY } from "./zarrDirectoryReaderCore";

export class SketchInputError extends Error {}

/** Sketch only consumes the first connection table, never a trajectory index. */
export class SketchFileLoader {
  private nextRead = 0;

  constructor(
    private readonly fs: Pick<vscode.FileSystem, "stat" | "readFile">,
    private readonly previewBytes: number,
    private readonly wholeFileCap: number,
    private readonly ranges: Pick<
      FileRangeReader,
      "read"
    > = new FileRangeReader(),
  ) {}

  async load(uri: vscode.Uri, format?: FileFormat) {
    const filename = getDisplayName(uri);
    const { size, type } = await this.fs.stat(uri);
    if (format !== "sdf" || (type & FILE_TYPE_DIRECTORY) !== 0) {
      throw new SketchInputError(
        `Cannot open ${filename} in Sketch. Choose a V2000 MOL or SDF file.`,
      );
    }
    if (uri.scheme === "file" && size >= this.previewBytes) {
      const payload = await this.ranges.read(
        uri.fsPath,
        0,
        this.previewBytes,
        this.nextRead++,
      );
      return { filename, payload, sketchPrefix: payload.length < size };
    }
    // VS Code providers only offer whole-file reads. Bound the read before
    // allocating it and send just the preview across the webview channel.
    if (size >= this.wholeFileCap) {
      throw new SketchInputError(
        `Cannot open ${filename} in Sketch. This provider must read the entire file. Choose a file smaller than ${this.wholeFileCap / (1024 * 1024)} MiB or open a local copy.`,
      );
    }
    const bytes = await this.fs.readFile(uri);
    const sketchPrefix = bytes.length > this.previewBytes;
    const payload = sketchPrefix
      ? new Uint8Array(bytes.subarray(0, this.previewBytes))
      : bytes;
    return { filename, payload, sketchPrefix };
  }
}
