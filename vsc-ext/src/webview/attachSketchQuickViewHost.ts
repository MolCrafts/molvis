/**
 * Host bridge for the Sketch editor tab and Sketch Quick look.
 *
 * Parallel to {@link attachQuickViewHost} for stage — no `page/` imports.
 * Handles init / loadFile / selectAtoms and publishes the sidebar outline.
 */

import type { HostToWebviewMessage, WebviewToHostMessage } from "../protocol";
import { reportError } from "./errorBoundary";
import { type MolMoleculeData, tryParseMolV2000 } from "./mol_v2000";
import { buildSketchOutline } from "./sketchOutline";
import { sketchPreviewText } from "./sketchPreviewText";

export type SketchHost = {
  postMessage: (message: WebviewToHostMessage) => void;
};

export type SketchQuickViewHostHandle = {
  dispose: () => void;
};

/** Host → sketch messages the Sketch surfaces understand. */
export const SKETCH_QUICK_VIEW_HOST_MESSAGE_TYPES = [
  "init",
  "applySettings",
  "loadFile",
  "loadPhase",
  "openUri",
  "triggerSave",
  "selectAtoms",
  "error",
] as const;

export { tryParseMolV2000 } from "./mol_v2000";

interface PreviewBoard {
  subscribe(listener: () => void): () => void;
  getMoleculeData(): MolMoleculeData;
  loadMoleculeData(data: MolMoleculeData): void;
  replaceSelectedAtoms(indices: readonly number[]): void;
}

export function attachSketchQuickViewHost(
  { board }: { board: PreviewBoard },
  options: { host: SketchHost; messages?: EventTarget },
): SketchQuickViewHostHandle {
  const { host, messages = window } = options;
  const unsubscribe = board.subscribe(() => {
    host.postMessage({
      type: "structureOutline",
      outline: buildSketchOutline(board.getMoleculeData()),
    });
  });

  const onMessage = (event: Event): void => {
    const msg = (event as MessageEvent<HostToWebviewMessage>).data;
    if (!msg || typeof msg !== "object" || !("type" in msg)) return;

    switch (msg.type) {
      case "init":
      case "applySettings":
        break;
      case "loadFile": {
        try {
          const text =
            !msg.format || msg.format === "sdf" ? sketchPreviewText(msg) : null;
          const data =
            text === null
              ? null
              : tryParseMolV2000(text, (reason) => {
                  throw new Error(reason);
                });
          // SketchFileLoader marks both whole files and prefixes. Generic
          // loads may contain other formats and clear the board quietly.
          if (!data && msg.sketchPrefix !== undefined) {
            throw new Error("Check the first MOL or SDF record.");
          }
          // Replace the document even on failure, including its undo history.
          board.loadMoleculeData(data ?? { atoms: [], bonds: [] });
        } catch (error) {
          reportError(
            host,
            `Cannot preview ${msg.filename} in Sketch. A complete V2000 connection table is required${msg.sketchPrefix ? " within the first 16 MiB" : ""}`,
            error,
          );
          board.loadMoleculeData({ atoms: [], bonds: [] });
        }
        break;
      }
      case "loadPhase":
        if (msg.phase === "cancelled")
          board.loadMoleculeData({ atoms: [], bonds: [] });
        break;
      case "openUri":
        // Sketch has no range reader for streamed files.
        board.loadMoleculeData({ atoms: [], bonds: [] });
        if (msg.format === "sdf")
          reportError(
            host,
            `Cannot preview ${msg.filename} in Sketch`,
            "Sketch requires a whole MOL or SDF record",
          );
        break;
      case "selectAtoms":
        // A sketch board is small enough that the tree always sends rows;
        // the range form exists for whole-frame selects on the stage.
        if (msg.indices) board.replaceSelectedAtoms(msg.indices);
        break;
      case "triggerSave":
        host.postMessage({
          type: "error",
          message:
            "MolVis: Save is unavailable in Sketch. Use Save Sketch document for an editable copy or Export image… for an image.",
          detail:
            "Your edits remain unsaved in this tab. Neither export updates the source document.",
        });
        break;
      default:
        break;
    }
  };

  messages.addEventListener("message", onMessage);

  return {
    dispose() {
      unsubscribe();
      messages.removeEventListener("message", onMessage);
    },
  };
}

export function postSketchQuickViewReady(host: SketchHost): void {
  host.postMessage({ type: "ready" });
}
