import {
  defaultMolvisConfig,
  ModeType,
  type Molvis,
  type MolvisConfig,
  type MolvisSetting,
  mountMolvis,
} from "@molcrafts/molvis-stage";
import {
  getAllAcceptExtensions,
  isStlPath,
  type LoadMode,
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
import { EmptyCanvas } from "@/components/viewer/MobileOpenHint";
import {
  OpenStructureDialog,
  type OpenStructureRequest,
} from "@/components/viewer/OpenStructureDialog";
import { useReportOperationStatus } from "@/hooks/useReportOperationStatus";
import { useViewerOperation } from "@/hooks/useViewerOperation";
import { chooseFile } from "@/lib/choose-file";
import { readDropUris } from "@/lib/drop-uris";
import { isReadonlySurface, useMountOpts } from "@/lib/mount-opts";
import { type OpenTarget, resolveDropTarget } from "@/lib/mrec-open";
import {
  bindLaunchQueue,
  fetchStructureFile,
  parseStructureSourceFromParams,
  stripStructureParamsFromLocation,
  takeSharedStructureFile,
} from "@/lib/open-structure";
import { reportStatus } from "@/lib/status-report";
import { isViewportHidden } from "@/lib/viewport-visibility";

interface MolvisWrapperProps {
  onMount?: (app: Molvis) => void;
  openFile: React.RefObject<(() => void) | null>;
  hasStructure: boolean;
  linkOpen: boolean;
  onLinkOpenChange: (open: boolean) => void;
  /**
   * Offered a drag's workspace URIs before this component reads
   * `dataTransfer`. Return `true` to claim the drop. See
   * {@link MountHostOpts.onDropUris}.
   */
  onDropUris?: (uris: string[]) => boolean;
}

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
  openFile,
  hasStructure,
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
  /** Dirty working tree must be resolved before a replace-style drop. */
  const [pendingDirtyDrop, setPendingDirtyDrop] = useState<OpenTarget | null>(
    null,
  );
  const [queuedDropFile, setQueuedDropFile] = useState<OpenTarget | null>(null);
  const [viewerReady, setViewerReady] = useState(false);
  const [viewerVisible, setViewerVisible] = useState(true);
  const [resumeState, setResumeState] = useState<ResumeState>("idle");
  const { feedback, running, run: runOperation } = useViewerOperation();
  const surface = useMountOpts().surface ?? "full";
  useReportOperationStatus(feedback);
  const runningRef = useRef(running);
  runningRef.current = running;
  const viewerReadyRef = useRef(viewerReady);
  viewerReadyRef.current = viewerReady;
  const resumeStateRef = useRef(resumeState);
  resumeStateRef.current = resumeState;
  const viewerVisibleRef = useRef(viewerVisible);
  viewerVisibleRef.current = viewerVisible;
  const pendingDirtyModeRef = useRef<LoadMode>("replace");
  /** Deep-link / share-target / launch-queue processed once per mount. */
  const openIngressDoneRef = useRef(false);

  const openStructure = useCallback(() => openFile.current?.(), [openFile]);
  const reportOpenFailure = useCallback((filename: string, cause: unknown) => {
    reportStatus(
      `Could not open ${filename}.`,
      "error",
      undefined,
      cause instanceof Error ? cause.message : String(cause),
      "The file could not be retrieved.",
    );
  }, []);

  const loadDroppedFile = async (
    file: OpenTarget,
    mode: LoadMode,
    copy: typeof DROP_COPY = DROP_COPY,
  ) => {
    const app = molvisRef.current;
    if (!app) return;
    await runOperation(
      async () => {
        // Throws with molrs parse detail on failure — keep that message.
        const outcome = await loadFileSmart(
          app,
          file,
          pickFormatRef.current,
          mode,
          pickBondMappingRef.current,
        );
        if (outcome === "cancelled") {
          throw new DOMException("File loading cancelled", "AbortError");
        }
        return outcome;
      },
      {
        ...copy,
        error: `Could not open ${file.name}.`,
        errorHint: "Check that the contents match the file format.",
      },
      { feedbackMode: "errors" },
    );
  };

  // The mount effect below must not depend on loadDroppedFile: it is recreated
  // every render, and listing it would tear down and rebuild the WebGL/WASM
  // engine on each one. Same latest-value-in-a-ref pattern as pickFormatRef.
  const loadDroppedFileRef = useRef(loadDroppedFile);
  loadDroppedFileRef.current = loadDroppedFile;

  const enqueueOrLoadFile = useCallback(
    (file: OpenTarget, mode: LoadMode = "replace") => {
      const app = molvisRef.current;
      if (!app) {
        setQueuedDropFile(file);
        return;
      }
      if (
        runningRef.current ||
        !viewerReadyRef.current ||
        resumeStateRef.current !== "idle" ||
        !viewerVisibleRef.current
      ) {
        setQueuedDropFile(file);
        reportStatus(
          `${file.name} queued — it will load when the viewer is ready.`,
          "info",
        );
        return;
      }
      // A mesh is added beside the scene, never in place of it, so there is
      // nothing for the unsaved-edits prompt to protect — and answering it
      // with "discard" would throw away edits the drop was never going to
      // touch.
      if (sceneHasUnsavedEdits(app) && !isStlPath(file.name)) {
        pendingDirtyModeRef.current = mode;
        setPendingDirtyDrop(file);
      } else {
        void loadDroppedFileRef.current(file, mode, DROP_COPY);
      }
    },
    [],
  );

  const enqueueOrLoadFileRef = useRef(enqueueOrLoadFile);
  enqueueOrLoadFileRef.current = enqueueOrLoadFile;

  const resolveDirtyDrop = async (action: "save" | "discard" | "cancel") => {
    const file = pendingDirtyDrop;
    setPendingDirtyDrop(null);
    if (!file || action === "cancel") return;
    const app = molvisRef.current;
    if (!app) return;
    if (action === "save") app.commitScene();
    else app.discardScene();
    await loadDroppedFile(file, pendingDirtyModeRef.current, DROP_COPY);
  };

  useEffect(() => {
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
      return;
    }
    if (!queuedDropFile) return;
    const file = queuedDropFile;
    setQueuedDropFile(null);
    const mode = sceneDropLoadMode(app.modifierPipeline);
    if (sceneHasUnsavedEdits(app) && !isStlPath(file.name)) {
      pendingDirtyModeRef.current = mode;
      setPendingDirtyDrop(file);
    } else {
      void loadDroppedFileRef.current(file, mode, DROP_COPY);
    }
  }, [
    queuedDropFile,
    resumeState,
    runOperation,
    running,
    viewerReady,
    viewerVisible,
  ]);

  // Deep link (?pdb= / ?url=), share-target hand-off, File Handling API.
  useEffect(() => {
    if (!viewerReady || openIngressDoneRef.current) return;
    openIngressDoneRef.current = true;

    const unbindLaunch = bindLaunchQueue((file) => {
      enqueueOrLoadFile(file, "replace");
    });

    void (async () => {
      if (typeof window === "undefined") return;
      const source = parseStructureSourceFromParams(
        new URLSearchParams(window.location.search),
      );
      if (!source) return;

      try {
        if (source.kind === "shared") {
          const file = await takeSharedStructureFile();
          if (file) {
            enqueueOrLoadFile(file, "replace");
          } else {
            reportStatus("No shared structure was found.", "info");
          }
        } else if (source.url) {
          reportStatus(`Downloading ${source.filename}…`, "info");
          const file = await fetchStructureFile(source.url, source.filename);
          if (
            !runningRef.current &&
            viewerReadyRef.current &&
            resumeStateRef.current === "idle" &&
            viewerVisibleRef.current
          ) {
            void loadDroppedFileRef.current(file, "replace", DROP_COPY);
          } else {
            enqueueOrLoadFile(file, "replace");
          }
        }
      } catch (err) {
        reportOpenFailure(source.filename, err);
      } finally {
        stripStructureParamsFromLocation();
      }
    })();

    return () => {
      unbindLaunch();
    };
  }, [viewerReady, enqueueOrLoadFile, reportOpenFailure]);

  const handleOpenFromLink = useCallback(
    (request: OpenStructureRequest) => {
      void (async () => {
        try {
          reportStatus(`Downloading ${request.filename}…`, "info");
          const file = await fetchStructureFile(request.url, request.filename);
          if (
            !runningRef.current &&
            viewerReadyRef.current &&
            resumeStateRef.current === "idle" &&
            viewerVisibleRef.current
          ) {
            void loadDroppedFileRef.current(file, "replace", DROP_COPY);
          } else {
            enqueueOrLoadFile(file, "replace");
          }
        } catch (err) {
          reportOpenFailure(request.filename, err);
        }
      })();
    },
    [enqueueOrLoadFile, reportOpenFailure],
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

    const baseSettings: Partial<MolvisSetting> = {
      grid: {
        enabled: false,
        size: 100,
        opacity: 0.5,
      },
      graphics: {
        hardwareScaling: 1.0,
        fxaa: true,
      },
    };
    const runtimeSettings = asObject(window.__MOLVIS_VSCODE_INIT__?.settings) as
      | Partial<MolvisSetting>
      | undefined;
    const settings: Partial<MolvisSetting> = {
      ...baseSettings,
      ...runtimeSettings,
      grid: {
        ...baseSettings.grid,
        ...(runtimeSettings?.grid ?? {}),
      },
      graphics: {
        ...baseSettings.graphics,
        ...(runtimeSettings?.graphics ?? {}),
      },
    };

    const app = mountMolvis(containerRef.current, config, settings);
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
      // A dropped `*.mrec` folder resolves to its File handles (read lazily
      // in the worker); anything else is the plain File. The item accessors
      // run synchronously inside `resolveDropTarget` before it awaits.
      const items = e.dataTransfer?.items;
      const files = e.dataTransfer?.files;
      const count = Math.max(items?.length ?? 0, files?.length ?? 0);
      const jobs: Promise<OpenTarget | null>[] = [];
      for (let i = 0; i < count; i++) {
        jobs.push(resolveDropTarget(items?.[i], files?.[i]));
      }
      void (async () => {
        try {
          const targets = (await Promise.all(jobs)).filter(
            (target): target is OpenTarget => target !== null,
          );
          for (const target of targets) {
            const pipeline = molvisRef.current?.modifierPipeline;
            enqueueOrLoadFileRef.current(
              target,
              pipeline ? sceneDropLoadMode(pipeline) : "replace",
            );
          }
        } catch (error: unknown) {
          reportStatus(
            "Could not open the dropped files.",
            "error",
            undefined,
            error instanceof Error ? error.message : String(error),
          );
        }
      })();
    };
    if (!readonly) {
      container.addEventListener("dragover", handleDragOver);
      container.addEventListener("drop", handleDrop);
    }

    return () => {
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
  }, [onMount, runOperation, surface]);

  useImperativeHandle(
    openFile,
    () => () =>
      chooseFile(getAllAcceptExtensions(), (file) =>
        enqueueOrLoadFile(file, "replace"),
      ),
    [enqueueOrLoadFile],
  );
  const editable = !isReadonlySurface(surface) && surface !== "canvas";
  return (
    <>
      <div
        ref={containerRef}
        aria-busy={running}
        style={{ position: "absolute", inset: 0, overflow: "hidden" }}
      />
      {editable && viewerReady && !hasStructure && !running && (
        <EmptyCanvas onOpen={openStructure} />
      )}
      <OpenStructureDialog
        open={linkOpen}
        onOpenChange={onLinkOpenChange}
        onSubmit={handleOpenFromLink}
      />
      <UnsavedSceneDialog
        open={pendingDirtyDrop !== null}
        busy={running}
        onCancel={() => void resolveDirtyDrop("cancel")}
        onSave={() => void resolveDirtyDrop("save")}
        onDiscard={() => void resolveDirtyDrop("discard")}
      />
    </>
  );
};

export default MolvisWrapper;
