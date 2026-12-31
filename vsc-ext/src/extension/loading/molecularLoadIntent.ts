/**
 * How the VS Code host should open a molecular file.
 *
 * On `file:` URIs the webview can use `open-uri` and request byte ranges.
 * On other providers it can only stream from a whole-file copy.
 */

import {
  decideIngest,
  type FileFormat,
  TRAJECTORY_WHOLE_FILE_CAP_BYTES,
} from "@molcrafts/molvis-stage/io/formats";

export type MolecularLoadIntent =
  | { action: "open-uri" }
  | { action: "read-bytes"; stream?: boolean }
  | { action: "refuse"; reason: string };

export function decideMolecularLoadIntent(
  format: FileFormat | undefined,
  byteLength: number,
  hostCanRange = true,
): MolecularLoadIntent {
  if (!format) {
    if (byteLength >= TRAJECTORY_WHOLE_FILE_CAP_BYTES) {
      return {
        action: "refuse",
        reason: `Cannot load ${(byteLength / (1024 * 1024)).toFixed(0)} MB without a format: the host would copy the whole file into memory.`,
      };
    }
    return { action: "read-bytes" };
  }
  const decision = decideIngest(format, byteLength, { hostCanRange });
  if (decision.path === "refuse") {
    return { action: "refuse", reason: decision.reason };
  }
  if (decision.path === "stream") {
    return hostCanRange
      ? { action: "open-uri" }
      : { action: "read-bytes", stream: true };
  }
  return { action: "read-bytes" };
}
