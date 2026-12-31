import type { HostToWebviewMessage } from "../protocol";
import { hostPayload } from "./hostPayload";

/** Never pass a cut-off connection table to the V2000 reader. */
export function sketchPreviewText(
  message: Extract<HostToWebviewMessage, { type: "loadFile" }>,
): string | null {
  const text = hostPayload(message.content, true);
  if (typeof text !== "string") return null;
  if (!message.sketchPrefix) return text;
  // Properties (including charges) can follow the last bond. A later
  // SDF record must not supply a missing terminator for the first.
  const boundary = /^(M {2}END|\$\$\$\$)[ \t]*$/m.exec(text);
  if (boundary?.[1] !== "M  END") return null;
  return text.slice(0, boundary.index + boundary[0].length);
}
