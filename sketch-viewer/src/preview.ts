import { productMarkUrl } from "@molcrafts/molvis-core/native-chrome";
/**
 * The read-only sketch board's header: the MolCrafts preview header
 * (`@molcrafts/ui/preview`, React in a shadow root), the same one MolPlot
 * charts and MolVis viewers show. It goes in the composer's `previewSlot`;
 * a notice for loading, empty and error states goes over the board.
 *
 * The sketch engine stays React-free: only this host package loads the UI.
 */
import type { SketchComposer } from "@molcrafts/molvis-sketch";
import { createNativeErrorBar } from "@molcrafts/ui/native-error";
import type {
  MountedPreviewHeader,
  MountedPreviewNotice,
  PreviewAction,
  PreviewState,
  PreviewTheme,
} from "@molcrafts/ui/preview";

export interface SketchPreview {
  setTitle(title: string | undefined): void;
  setState(state: PreviewState): void;
  destroy(): void;
}

/**
 * Mount the header for a read-only composer. Title and state may be set
 * before the UI has loaded; they apply when it mounts. `null` for an editor.
 */
export function createSketchPreview(
  composer: SketchComposer,
  init: { title?: string; startDrawing(): void; reconnect?: () => void },
): SketchPreview | null {
  const slot = composer.previewSlot;
  if (!slot) return null;
  let title = init.title;
  let state: PreviewState = { kind: "ready" };
  let fullscreenError: string | null = null;
  let header: MountedPreviewHeader | null = null;
  let notice: MountedPreviewNotice | null = null;
  let fileName: (
    title: string | undefined,
    ext: string,
    fallback?: string,
  ) => string = (_t, ext) => `sketch.${ext}`;
  let destroyed = false;

  const noticeHost = slot.ownerDocument.createElement("div");
  noticeHost.style.cssText = "position:absolute;inset:0";
  composer.stageElement.append(noticeHost);

  const setFullscreen = async (on: boolean) => {
    try {
      if (on) await composer.root.requestFullscreen();
      else await slot.ownerDocument.exitFullscreen();
      fullscreenError = null;
    } catch (error) {
      fullscreenError = error instanceof Error ? error.message : String(error);
    }
    refresh();
  };

  const actions = (): PreviewAction[] => {
    const empty = !composer.board.hasContent();
    const doc = slot.ownerDocument;
    const full = doc.fullscreenElement === composer.root;
    const list: PreviewAction[] = [
      {
        kind: "button",
        id: "fit",
        label: "Reset view",
        icon: "reset-view",
        group: "view",
        shortcut: "f",
        disabled: empty,
        run: () => composer.board.fitToView(),
      },
      {
        kind: "button",
        id: "zoom-in",
        label: "Zoom in",
        icon: "zoom-in",
        group: "view",
        shortcut: "+",
        disabled: empty,
        run: () => composer.board.zoomBy(1.25),
      },
      {
        kind: "button",
        id: "zoom-out",
        label: "Zoom out",
        icon: "zoom-out",
        group: "view",
        shortcut: "-",
        disabled: empty,
        run: () => composer.board.zoomBy(0.8),
      },
    ];
    if (state.kind === "error" && init.reconnect) {
      list.unshift({
        kind: "button",
        id: "reconnect",
        label: "Reconnect",
        icon: "open",
        group: "view",
        run: init.reconnect,
      });
    }
    if (doc.fullscreenEnabled) {
      list.push({
        kind: "toggle",
        id: "fullscreen",
        label: full ? "Exit fullscreen" : "Fullscreen",
        icon: full ? "exit-fullscreen" : "fullscreen",
        group: "view",
        pressed: full,
        onToggle: (next) => void setFullscreen(next),
      });
    }
    list.push({
      kind: "button",
      id: "export",
      label: "Export",
      icon: "export",
      group: "export",
      disabled: empty,
      run: () => composer.openImageExport(fileName(title, "png", "sketch")),
    });
    return list;
  };

  const shown = (): PreviewState => {
    if (state.kind === "error") return state;
    if (fullscreenError !== null) {
      return {
        kind: "error",
        message: "Could not change fullscreen view.",
        detail: fullscreenError,
      };
    }
    if (state.kind === "ready" && !composer.board.hasContent()) {
      return {
        kind: "empty",
        message: "No drawing on the board.",
        action: { label: "Open editor", run: init.startDrawing },
      };
    }
    return state;
  };

  function refresh(): void {
    const { atoms, bonds } = composer.counts();
    const now = shown();
    header?.update({
      title,
      meta:
        now.kind === "ready" && atoms > 0
          ? `${atoms} atoms · ${bonds} bonds`
          : undefined,
      actions: actions(),
    });
    notice?.update(now);
  }

  const unsubscribe = composer.board.subscribe(() => refresh());
  const hostTheme = (): PreviewTheme | undefined => {
    const scheme = getComputedStyle(slot).colorScheme;
    return scheme === "light" || scheme === "dark" ? scheme : undefined;
  };
  const onTheme = () => {
    const theme = hostTheme();
    header?.setTheme(theme);
    notice?.setTheme(theme);
  };
  window.addEventListener("molvis:theme-change", onTheme);
  const onFullscreen = () => refresh();
  slot.ownerDocument.addEventListener("fullscreenchange", onFullscreen);

  import("@molcrafts/ui/preview")
    .then((mount) => {
      if (destroyed) return;
      fileName = mount.previewFileName;
      const options = { theme: hostTheme() };
      header = mount.mountPreviewHeader(
        slot,
        {
          mode: "readonly",
          product: "MolVis Sketch",
          productMarkUrl,
          title,
          actions: actions(),
        },
        options,
      );
      notice = mount.mountPreviewNotice(noticeHost, shown(), options);
      refresh();
    })
    .catch((error: unknown) => {
      slot.replaceChildren(
        createNativeErrorBar({
          sentence: "Could not show the preview header.",
          detail: error instanceof Error ? error.message : String(error),
        }),
      );
    });

  return {
    setTitle(next) {
      title = next;
      refresh();
    },
    setState(next) {
      state = next;
      refresh();
    },
    destroy() {
      destroyed = true;
      unsubscribe();
      window.removeEventListener("molvis:theme-change", onTheme);
      slot.ownerDocument.removeEventListener("fullscreenchange", onFullscreen);
      header?.destroy();
      notice?.destroy();
      noticeHost.remove();
    },
  };
}
