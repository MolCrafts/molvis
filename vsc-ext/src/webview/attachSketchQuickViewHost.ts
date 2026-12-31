/**
 * Host bridge for the Sketch editor tab and Sketch Quick look.
 *
 * Parallel to {@link attachQuickViewHost} for stage — no `page/` imports.
 * Handles init / loadFile / selectAtoms and publishes the sidebar outline.
 */

import type { HostToWebviewMessage, WebviewToHostMessage } from "../protocol";
import { type MolMoleculeData, tryParseMolV2000 } from "./mol_v2000";
import { buildSketchOutline } from "./sketchOutline";

type SketchComposer = {
  board: {
    subscribe(listener: () => void): () => void;
    getMoleculeData(): Parameters<typeof buildSketchOutline>[0];
    loadMoleculeData(data: MolMoleculeData): void;
    replaceSelectedAtoms(indices: readonly number[]): void;
  };
};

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

function payloadToText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (content instanceof Uint8Array) {
    try {
      return new TextDecoder("utf-8", { fatal: false }).decode(content);
    } catch {
      return null;
    }
  }
  return null;
}

function publishOutline(composer: SketchComposer, host: SketchHost): void {
  host.postMessage({
    type: "structureOutline",
    outline: buildSketchOutline(composer.board.getMoleculeData()),
  });
}

export function attachSketchQuickViewHost(
  composer: SketchComposer,
  options: { host: SketchHost; messages?: EventTarget },
): SketchQuickViewHostHandle {
  const { host, messages = window } = options;
  const unsubscribe = composer.board.subscribe(() => {
    publishOutline(composer, host);
  });

  const onMessage = (event: Event): void => {
    const msg = (event as MessageEvent).data as
      | HostToWebviewMessage
      | undefined;
    if (!msg || typeof msg !== "object" || !("type" in msg)) return;

    switch (msg.type) {
      case "init":
      case "applySettings":
        break;
      case "loadFile": {
        const text = payloadToText(msg.content);
        if (!text) break;
        const data = tryParseMolV2000(text);
        if (data) {
          composer.board.loadMoleculeData(data);
        }
        break;
      }
      case "selectAtoms":
        // A sketch board is small enough that the tree always sends rows;
        // the range form exists for whole-frame selects on the stage.
        if (msg.indices) composer.board.replaceSelectedAtoms(msg.indices);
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
