/**
 * Host bridge for the Sketch editor tab and Sketch Quick look.
 *
 * Parallel to {@link attachQuickViewHost} for stage — no `page/` imports.
 * Handles init / loadFile / selectAtoms and publishes the sidebar outline.
 */

import type { SketchComposer } from "@molcrafts/molvis-sketch";
import type { HostToWebviewMessage, WebviewToHostMessage } from "../protocol";
import { reportError } from "./errorBoundary";
import { tryParseMolV2000 } from "./mol_v2000";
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
  "triggerSave",
  "selectAtoms",
  "error",
] as const;

export { tryParseMolV2000 } from "./mol_v2000";

function publishOutline(composer: SketchComposer, host: SketchHost): void {
  host.postMessage({
    type: "structureOutline",
    outline: buildSketchOutline(composer.board.getMoleculeData()),
  });
}

export function attachSketchQuickViewHost(
  composer: SketchComposer,
  options: { host: SketchHost },
): SketchQuickViewHostHandle {
  const { host } = options;
  const unsubscribe = composer.board.subscribe(() => {
    publishOutline(composer, host);
  });

  const onMessage = (event: MessageEvent): void => {
    const msg = event.data as HostToWebviewMessage | undefined;
    if (!msg || typeof msg !== "object" || !("type" in msg)) return;

    switch (msg.type) {
      case "init":
      case "applySettings":
        break;
      case "loadFile": {
        try {
          const text = sketchPreviewText(msg);
          const data = text && tryParseMolV2000(text);
          if (!data) throw new Error("Check the first MOL or SDF record.");
          composer.board.loadMoleculeData(data);
        } catch (error) {
          reportError(
            host,
            `Cannot open ${msg.filename} in Sketch. A complete V2000 connection table is required${msg.sketchPrefix ? " within the first 16 MiB" : ""}`,
            error,
          );
        }
        break;
      }
      case "selectAtoms":
        // A sketch board is small enough that the tree always sends rows;
        // the range form exists for whole-frame selects on the stage.
        if (msg.indices) composer.board.replaceSelectedAtoms(msg.indices);
        break;
      case "triggerSave":
        break;
      default:
        break;
    }
  };

  window.addEventListener("message", onMessage);

  return {
    dispose() {
      unsubscribe();
      window.removeEventListener("message", onMessage);
    },
  };
}

export function postSketchQuickViewReady(host: SketchHost): void {
  host.postMessage({ type: "ready" });
}
