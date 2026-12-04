import type { MenuItem } from "@fluentui/web-components/menu-item/class.js";
import { observeNativeTheme } from "@molcrafts/molvis-core/native-theme";
import {
  getThemePreference,
  setTheme,
  subscribeTheme,
  systemTheme,
  type ThemePreference,
} from "@molcrafts/molvis-core/theme";
import {
  createSketchCommandMenu,
  listFragmentTemplates,
  MoleculeLayout,
  SketchComposer,
  type SketchDocument,
} from "@molcrafts/molvis-sketch";
import { createSketchPreview } from "../preview";
import { SketchBoardRpc } from "./board_rpc";
import {
  type BridgeSocket,
  type BridgeStatus,
  SketchPageBridge,
} from "./page_bridge";
import { SketchEditor } from "./sketch_editor";

/**
 * Entry of the sketch page the Python package ships as `molvis/sketch_dist`.
 *
 * Mounts a `SketchComposer` over the whole page. `surface=canvas` drops the
 * tool rails. `surface=preview` is the read-only mode: the MolCrafts preview
 * header (reset view, zoom, fullscreen, PNG / SVG export) and a board a
 * click cannot draw on. `title=` names what it shows. Without a `ws_url` the
 * page is a plain standalone editor.
 */
const search = window.location.search;
const params = new URLSearchParams(search);
const surface = params.get("surface");
const endpoint = SketchPageBridge.readEndpoint(search);
const root = document.getElementById("molvis-sketch-root") ?? document.body;
const hostTheme = params.get("theme");
const choices = new Map<ThemePreference, MenuItem>();
const applyTheme = () => {
  const preference = getThemePreference();
  const host =
    hostTheme === "light" || hostTheme === "dark" ? hostTheme : systemTheme();
  document.documentElement.style.colorScheme =
    preference === "system" ? host : preference;
  for (const [mode, item] of choices) item.checked = mode === preference;
  window.dispatchEvent(new Event("molvis:theme-change"));
};
const releasePreference = subscribeTheme(applyTheme);
applyTheme();
const releaseDocumentTheme = observeNativeTheme(document.documentElement);
const composer = new SketchComposer({
  gui: surface !== "canvas",
  mode: surface === "preview" ? "readonly" : "edit",
});
const editor =
  surface !== "canvas" && surface !== "preview"
    ? new SketchEditor(composer)
    : null;
if (editor) editor.mount(root);
else composer.mount(root);
if (editor) {
  const bar = composer.commonBar;
  if (bar) {
    const { menu, list, hint } = createSketchCommandMenu("Theme", "theme");
    menu.className = "msk-editor__theme";
    for (const mode of ["system", "light", "dark"] as const) {
      const item = document.createElement("fluent-menu-item") as MenuItem;
      item.role = "menuitemradio";
      item.checked = getThemePreference() === mode;
      item.textContent = mode[0].toUpperCase() + mode.slice(1);
      item.addEventListener("change", () => {
        if (item.checked && getThemePreference() !== mode) setTheme(mode);
      });
      choices.set(mode, item);
      list.append(item);
    }
    bar.append(menu, hint);
  }
  const board = composer.board;
  const storageKey = `molvis-sketch:document:${JSON.stringify(
    endpoint ? [endpoint.wsUrl, endpoint.session] : [],
  )}`;
  try {
    const saved = window.sessionStorage.getItem(storageKey);
    if (saved !== null) {
      board.loadSketchDocument(JSON.parse(saved) as SketchDocument);
      board.fitToView();
    }
  } catch (error) {
    console.warn("Could not restore the Sketch drawing", error);
  }
  // This event includes undo, redo, and document loads. Save synchronously
  // so refreshing immediately after an edit restores the committed contents.
  board.events.on("history-change", () => {
    try {
      window.sessionStorage.setItem(
        storageKey,
        JSON.stringify(board.getSketchDocument()),
      );
    } catch (error) {
      console.warn("Could not save the Sketch drawing for reload", error);
    }
  });
}
window.addEventListener("beforeunload", () => {
  releaseDocumentTheme();
  releasePreference();
  void editor?.destroy();
});

let connected = false;
function onStatus(status: BridgeStatus): void {
  if (status.kind === "connecting") {
    preview?.setState({ kind: "loading", message: "Connecting to MolVis…" });
  } else if (status.kind === "ready") {
    connected = true;
    const loaded = composer.board.hasContent();
    preview?.setState(
      loaded
        ? { kind: "ready" }
        : { kind: "loading", message: "Waiting for the drawing…" },
    );
  } else {
    const taken =
      status.code === 1013 || /already bound/.test(status.reason ?? "");
    const reason = status.reason || `Connection closed (code ${status.code}).`;
    preview?.setState({
      kind: "error",
      explanation: taken
        ? "Close the other preview before reconnecting."
        : undefined,
      detail: reason,
      message: taken
        ? "This preview is open in another window."
        : connected
          ? "Lost the connection to MolVis."
          : "Could not reach MolVis.",
    });
    connected = false;
  }
}

const bridge = endpoint
  ? new SketchPageBridge(
      endpoint,
      new SketchBoardRpc(
        composer.board,
        new MoleculeLayout(),
        listFragmentTemplates,
      ),
      (url) => new WebSocket(url) as unknown as BridgeSocket,
      onStatus,
    )
  : null;
const preview = createSketchPreview(composer, {
  title: params.get("title") ?? undefined,
  reconnect: bridge ? () => bridge.connect() : undefined,
  startDrawing: () => {
    const url = new URL(location.href);
    url.searchParams.delete("surface");
    location.assign(url);
  },
});

if (bridge) {
  // A drawing arriving is what makes the board ready to look at.
  composer.board.subscribe(() => {
    if (connected && composer.board.hasContent()) {
      preview?.setState({ kind: "ready" });
    }
  });
  bridge.connect();
}
