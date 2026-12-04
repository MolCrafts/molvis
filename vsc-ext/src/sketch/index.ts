/**
 * Sketch surface — editor tab and Sketch Quick look share this entry.
 *
 * Does **not** import `page/` (page depends on sketch; hosts never reverse that).
 * Chrome is package-owned via `SketchComposer({ gui: true })`.
 */

import { observeNativeTheme } from "@molcrafts/molvis-core/native-theme";
import { SketchComposer } from "@molcrafts/molvis-sketch";
import type { WebviewToHostMessage } from "../protocol";
import {
  attachSketchQuickViewHost,
  postSketchQuickViewReady,
} from "../webview/attachSketchQuickViewHost";

declare const acquireVsCodeApi: () => {
  postMessage: (message: WebviewToHostMessage) => void;
};

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(
      String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)),
    );
  }
  return btoa(chunks.join(""));
}

const host = acquireVsCodeApi();

const root = document.getElementById("root");
if (!root) {
  throw new Error("MolVis Sketch root is missing");
}

root.style.cssText = [
  "position:absolute",
  "inset:0",
  "margin:0",
  "display:block",
].join(";");

const releaseDocumentTheme = observeNativeTheme(document.documentElement);
const composer = new SketchComposer({
  gui: true,
  mode: "edit",
  onExportFile: async (blob, suggestedName) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    host.postMessage({
      type: "saveFile",
      data: bytesToBase64(bytes),
      suggestedName,
    });
  },
});

composer.mount(root);

const bridge = attachSketchQuickViewHost(composer, { host });
postSketchQuickViewReady(host);

window.addEventListener("beforeunload", () => {
  releaseDocumentTheme();
  bridge.dispose();
  composer.unmount();
});
