import {
  defaultMolvisConfig,
  ModeType,
  type Molvis,
  type MolvisConfig,
  type MolvisSetting,
  mountMolvis,
} from "@molcrafts/molvis-stage";
import {
  extractMessage,
  getAllAcceptExtensions,
  isStlPath,
  sceneDropLoadMode,
} from "@molcrafts/molvis-stage/io";
import type React from "react";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { useBondMappingPicker } from "@/components/bond-column-mapping-dialog";
import {
  loadFileSmart,
  useFormatPicker,
} from "@/components/format-picker-dialog";
import {
  sceneHasUnsavedEdits,
  UnsavedSceneDialog,
} from "@/components/unsaved-scene-dialog";
import {
  OpenStructureDialog,
  type OpenStructureRequest,
} from "@/components/viewer/OpenStructureDialog";
import { useReportOperationStatus } from "@/hooks/useReportOperationStatus";
import { useViewerOperation } from "@/hooks/useViewerOperation";
import { chooseFile } from "@/lib/choose-file";
import { DropQueue } from "@/lib/drop-queue";
import { readDropUris } from "@/lib/drop-uris";
import { isReadonlySurface, useMountOpts } from "@/lib/mount-opts";
import {
  bindLaunchQueue,
  fetchStructureFile,
  originOf,
  parseStructureSourceFromParams,
  type StructureSource,
  stripStructureParamsFromLocation,
  takeSharedStructureFile,
} from "@/lib/open-structure";
import { reportStatus } from "@/lib/status-report";
import { pageGrid, restoreViewerSettings } from "@/lib/viewer-settings";
import { isViewportHidden } from "@/lib/viewport-visibility";

export interface MolvisWrapperProps {
  onMount?: (app: Molvis) => void;
  /**
   * Whether structures sent to the page itself — a deep link, a shared file,
   * a file opened with the installed app — load here.
   */
  ownsPage: boolean;
  /** Receives the command that asks for a file to open here. */
  openFile?: React.RefObject<(() => void) | null>;
  linkOpen: boolean;
  onLinkOpenChange: (open: boolean) => void;
  /**
   * Offered a drag's workspace URIs before this component reads
   * `dataTransfer`. Return `true` to claim the drop. See
   * {@link MountHostOpts.onDropUris}.
   */
  onDropUris?: (uris: string[]) => boolean;
}

type DirtyAction = "save" | "discard" | "cancel";
type ResumeState = "idle" | "requested" | "failed";

const START_COPY = {
  running: "Starting the molecular viewer…",
  success: "Molecular viewer ready",
  error: "Could not start the molecular viewer",
};

const DROP_COPY = {
  running: "Loading the dropped file…",
  success: "Dropped file loaded",
  error: "Could not load the dropped file",
};
const RESUME_COPY = {
  running: "Resuming the molecular viewer…",
  success: "Molecular viewer resumed",
  error: "Could not resume the molecular viewer",
};

type RuntimeInitPayload = {
  config?: unknown;
  settings?: unknown;
};

declare global {
  interface Window {
    __MOLVIS_VSCODE_INIT__?: RuntimeInitPayload;
  }
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function mergeUiConfig(
  baseUi: NonNullable<MolvisConfig["ui"]>,
  overrideUi: Partial<NonNullable<MolvisConfig["ui"]>> | undefined,
): NonNullable<MolvisConfig["ui"]> {
  return {
    ...baseUi,
    ...overrideUi,
    contextMenu: overrideUi?.contextMenu ?? baseUi.contextMenu,
  };
}

/**
 * Mounts a MolVis core instance into a full-size container and handles cleanup.
 */
const MolvisWrapper: React.FC<MolvisWrapperProps> = ({
  onMount,
  ownsPage,
  openFile,
  linkOpen,
  onLinkOpenChange,
  onDropUris,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  // Read through a ref: the drop handler is registered once by the engine
  // effect, which must not re-run when a host swaps the callback.
  const onDropUrisRef = useRef(onDropUris);
  onDropUrisRef.current = onDropUris;
  const molvisRef = useRef<Molvis | null>(null);
  const pickFormat = useFormatPicker();
  const pickFormatRef = useRef(pickFormat);
  pickFormatRef.current = pickFormat;
  const pickBondMapping = useBondMappingPicker();
  const pickBondMappingRef = useRef(pickBondMapping);
  pickBondMappingRef.current = pickBondMapping;
  const [pendingDirtyDrop, setPendingDirtyDrop] = useState<{
    name: string;
    resolve: (action: DirtyAction) => void;
  } | null>(null);
  const [viewerReady, setViewerReady] = useState(false);
  const [viewerVisible, setViewerVisible] = useState(true);
  const [resumeState, setResumeState] = useState<ResumeState>("idle");
  const {
    feedback,
    running: starting,
    run: runOperation,
  } = useViewerOperation();
  // The queue reports file failures together after Stage finishes sending
  // progress. Startup and resume feedback still go straight to the overlay.
  const { running: loading, run: runLoad } = useViewerOperation();
  const running = starting || loading;
  const surface = useMountOpts().surface ?? "full";
  useReportOperationStatus(feedback);
  /** Deep-link / share-target / launch-queue processed once per mount. */
  const openIngressDoneRef = useRef(false);

  const reportOpenFailure = useCallback((filename: string, cause: unknown) => {
    reportStatus(
      `Could not open ${filename}.`,
      "error",
      undefined,
      cause instanceof Error ? cause.message : String(cause),
      "The file could not be retrieved.",
    );
  }, []);

  const [queue] = useState(
    () =>
      new DropQueue(
        async (file) => {
          const app = molvisRef.current;
          if (!app) return false;
          // Mesh overlays never discard scene edits.
          if (isStlPath(file.name) || !sceneHasUnsavedEdits(app)) return true;
          const action = await new Promise<DirtyAction>((resolve) =>
            setPendingDirtyDrop({ name: file.name, resolve }),
          );
          if (action === "cancel" || molvisRef.current !== app) return false;
          if (action === "save") app.commitScene();
          else app.discardScene();
          return true;
        },
        () => {
          const app = molvisRef.current;
          return app ? sceneDropLoadMode(app.modifierPipeline) : "replace";
        },
        async (file, mode) => {
          const app = molvisRef.current;
          if (!app) return;
          const result = await runLoad(
            () =>
              loadFileSmart(
                app,
                file,
                pickFormatRef.current,
                mode,
                pickBondMappingRef.current,
                originOf(file),
              ),
            { ...DROP_COPY, error: `Could not open ${file.name}.` },
            { feedbackMode: "errors" },
          );
          if (!result.ok && molvisRef.current === app) throw result.error;
        },
        (failures) => {
          reportStatus(
            `Could not open ${failures.map(({ name }) => name).join(", ")}.`,
            "error",
            undefined,
            failures.length === 1
              ? extractMessage(failures[0].error)
              : failures
                  .map(({ name, error }) => `${name}: ${extractMessage(error)}`)
                  .join("\n"),
            "Check that the contents match the file format.",
          );
        },
        (name) =>
          reportStatus(
            `${name} queued — it will load when the viewer is ready.`,
            "info",
          ),
      ),
  );

  const resolveDirtyDrop = (action: DirtyAction) => {
    setPendingDirtyDrop(null);
    pendingDirtyDrop?.resolve(action);
  };

  useEffect(() => {
    queue.setReady(
      !running && viewerReady && viewerVisible && resumeState === "idle",
    );
    if (running || !viewerReady || !viewerVisible) return;
    const app = molvisRef.current;
    if (!app) return;
    if (resumeState !== "idle") {
      if (resumeState === "failed") return;
      void runOperation(
        async () => {
          try {
            await app.start();
          } catch (error) {
            app.stop();
            throw error;
          }
        },
        RESUME_COPY,
        { feedbackMode: "errors", paintRunning: false },
      ).then((result) => {
        if (molvisRef.current !== app) return;
        setResumeState((current) => {
          if (current !== "requested") return current;
          return result.ok ? "idle" : "failed";
        });
      });
    }
  }, [queue, resumeState, runOperation, running, viewerReady, viewerVisible]);

  // Deep link (?pdb= / ?url=), share-target hand-off, File Handling API.
  useEffect(() => {
    if (!ownsPage || !viewerReady || openIngressDoneRef.current) return;
    openIngressDoneRef.current = true;

    const unbindLaunch = bindLaunchQueue((file) => {
      void queue.open(file);
    });

    void (async () => {
      if (typeof window === "undefined") return;
      let source: StructureSource | null = null;
      try {
        source = parseStructureSourceFromParams(
          new URLSearchParams(window.location.search),
        );
        if (!source) return;

        if (source.kind === "shared") {
          const file = await takeSharedStructureFile();
          if (file) {
            void queue.open(file);
          } else {
            reportStatus("No shared structure was found.", "info");
          }
        } else if (source.url) {
          reportStatus(`Downloading ${source.filename}…`, "info");
          const file = await fetchStructureFile(source.url, source.filename);
          void queue.open(file);
        }
      } catch (err) {
        reportOpenFailure(source?.filename ?? "the structure link", err);
      } finally {
        stripStructureParamsFromLocation();
      }
    })();

    return () => {
      unbindLaunch();
    };
  }, [ownsPage, viewerReady, queue, reportOpenFailure]);

  const handleOpenFromLink = useCallback(
    (request: OpenStructureRequest) => {
      void (async () => {
        try {
          reportStatus(`Downloading ${request.filename}…`, "info");
          const file = await fetchStructureFile(request.url, request.filename);
          void queue.open(file);
        } catch (err) {
          reportOpenFailure(request.filename, err);
        }
      })();
    },
    [queue, reportOpenFailure],
  );

  useEffect(() => {
    if (!containerRef.current) return;

    // The read-only preview looks at the scene and cannot change it: no
    // canvas panels, no context menu (it switches modes), view mode only,
    // and no drop-to-load.
    const readonly = isReadonlySurface(surface);
    const baseUiConfig: NonNullable<MolvisConfig["ui"]> = {
      showStatusPanel: false,
      showModePanel: false,
      showViewPanel: !readonly,
      showInfoPanel: !readonly,
      showPerfPanel: !readonly,
      showTrajPanel: false,
      showContextMenu: !readonly,
      contextMenu: {
        // Keep mode / panel menu items (short core titles). Hosts may
        // append only — do not strip to a single Shot entry.
        buildItems: ({ items }) => [...items],
      },
    };
    const baseConfig: MolvisConfig = {
      showUI: true,
      useRightHandedSystem: true,
      ui: baseUiConfig,
      ...(readonly && { enabledModes: [ModeType.View] }),
    };
    const runtimeConfig = asObject(window.__MOLVIS_VSCODE_INIT__?.config);
    const config = defaultMolvisConfig({
      ...baseConfig,
      ...(runtimeConfig as Partial<MolvisConfig>),
      ui: mergeUiConfig(
        baseUiConfig,
        (runtimeConfig as Partial<MolvisConfig>)?.ui,
      ),
    });

    const hostSettings = asObject(window.__MOLVIS_VSCODE_INIT__?.settings) as
      | Partial<MolvisSetting>
      | undefined;
    const app = mountMolvis(containerRef.current, config, {
      ...hostSettings,
      grid: { ...pageGrid, ...hostSettings?.grid },
    });
    // A saved post-processing effect may be unavailable on this device.
    try {
      restoreViewerSettings(app.settings, hostSettings);
    } catch (error) {
      reportStatus(
        "Could not restore all viewer settings",
        "warning",
        undefined,
        String(error),
      );
    }
    molvisRef.current = app;
    let startupComplete = false;
    let viewportVisible = true;

    // The canvas keeps Babylon's default clear colour, the same one the
    // stage's own surfaces show (`stage/src/viewport_settings.ts` drops its
    // clearColor for exactly this reason). Painting it from a CSS token here
    // was the only thing making the Page and Quick look disagree about the
    // background. A host that wants a specific colour still says so through
    // the `background` mount option below.

    void runOperation(
      async () => {
        try {
          await app.start();
        } catch (error) {
          // Molvis marks itself running before the initial frame render.
          // Roll that flag/world loop back so this operation's Retry is real.
          app.stop();
          setViewerReady(false);
          throw error;
        }
        if (molvisRef.current !== app) {
          throw new DOMException("Viewer mount cancelled", "AbortError");
        }
        startupComplete = true;
        if (!viewportVisible) app.stop();
        setViewerReady(true);
        onMount?.(app);
      },
      START_COPY,
      { feedbackMode: "errors", paintRunning: false },
    );

    // Resize is owned by MolvisApp (container ResizeObserver). Hosts only
    // opt into visibility pause for multi-cell notebook embeds.
    //
    // `isViewportHidden` ignores 0-area boxes — opening a side rail briefly
    // collapses the canvas flex slot, and IntersectionObserver reports
    // isIntersecting:false even though the viewer is still on screen.
    // Treating that as a hide called stop() then resume→start(), which
    // force-rebuilds the loaded scene. Real off-screen hides (notebook
    // cells) still debounce 150ms before stop().
    let hideStopTimer: ReturnType<typeof setTimeout> | undefined;
    let intersecting = true;
    let enginePausedForHide = false;
    // Report and notebook embeds sit below the fold, then flicker through a
    // 0-area layout. Stopping there paints "Molecular viewer resumed" and a
    // click-to-clear layer when the cell comes back. Only the full page
    // pauses an off-screen engine.
    const pauseWhenHidden = surface === "full";
    const visibilityObserver = pauseWhenHidden
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              intersecting = !isViewportHidden(entry);
              const m = molvisRef.current;
              if (!m || !startupComplete) {
                viewportVisible = intersecting;
                setViewerVisible(intersecting);
                continue;
              }
              if (intersecting) {
                if (hideStopTimer !== undefined) {
                  clearTimeout(hideStopTimer);
                  hideStopTimer = undefined;
                }
                viewportVisible = true;
                setViewerVisible(true);
                if (enginePausedForHide) {
                  enginePausedForHide = false;
                  setResumeState("requested");
                }
              } else {
                if (hideStopTimer !== undefined) clearTimeout(hideStopTimer);
                hideStopTimer = setTimeout(() => {
                  hideStopTimer = undefined;
                  if (intersecting) return;
                  viewportVisible = false;
                  setViewerVisible(false);
                  setResumeState("idle");
                  enginePausedForHide = true;
                  molvisRef.current?.stop();
                }, 150);
              }
            }
          },
          { threshold: 0 },
        )
      : null;
    if (visibilityObserver && containerRef.current) {
      visibilityObserver.observe(containerRef.current);
    }

    const container = containerRef.current;
    const handleDragOver = (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const handleDrop = (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      // A drag from the host's file explorer carries `text/uri-list` and no
      // `File` — a webview cannot read a workspace file, so only the host can
      // load it. Offer it first, and stop if the host claims it, or the same
      // drag would be loaded twice.
      const hostUris = readDropUris(e.dataTransfer);
      if (hostUris.length > 0 && onDropUrisRef.current?.(hostUris)) return;
      if (e.dataTransfer)
        void queue.drop(e.dataTransfer.files, e.dataTransfer.items);
    };
    if (!readonly) {
      container.addEventListener("dragover", handleDragOver);
      container.addEventListener("drop", handleDrop);
    }

    return () => {
      queue.setReady(false);
      if (hideStopTimer !== undefined) clearTimeout(hideStopTimer);
      container.removeEventListener("dragover", handleDragOver);
      container.removeEventListener("drop", handleDrop);
      visibilityObserver?.disconnect();
      if (molvisRef.current) {
        molvisRef.current.destroy();
        molvisRef.current = null;
      }
      setViewerReady(false);
      setViewerVisible(false);
      setResumeState("idle");
    };
  }, [onMount, queue, runOperation, surface]);

  useImperativeHandle(
    openFile,
    () => () =>
      chooseFile(getAllAcceptExtensions(), (file) => void queue.open(file)),
    [queue],
  );
  return (
    <>
      <div
        ref={containerRef}
        aria-busy={running}
        style={{ position: "absolute", inset: 0, overflow: "hidden" }}
      />
      <OpenStructureDialog
        open={linkOpen}
        onOpenChange={onLinkOpenChange}
        onSubmit={handleOpenFromLink}
      />
      <UnsavedSceneDialog
        open={pendingDirtyDrop !== null}
        title={
          pendingDirtyDrop
            ? `Unsaved edits before opening ${pendingDirtyDrop.name}`
            : undefined
        }
        busy={running}
        onCancel={() => resolveDirtyDrop("cancel")}
        onSave={() => resolveDirtyDrop("save")}
        onDiscard={() => resolveDirtyDrop("discard")}
      />
    </>
  );
};

export default MolvisWrapper;
