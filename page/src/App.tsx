import {
  Button,
  createFocusOutlineStyle,
  makeStyles,
  mergeClasses,
  Spinner,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  FullScreenMinimizeRegular,
  PanelLeftRegular,
} from "@fluentui/react-icons";
import type { Molvis } from "@molcrafts/molvis-stage";
import { Workspace, type WorkspaceDocument } from "@molcrafts/ui/workspace";
import type React from "react";
import type { ReactNode } from "react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  Group,
  Panel,
  type PanelSize,
  Separator,
  useDefaultLayout,
} from "react-resizable-panels";
import { WorkbenchSidePanel } from "@/components/blocks/workbench-side-panel";
import { BondMappingPickerProvider } from "@/components/bond-column-mapping-dialog";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { FormatPickerProvider } from "@/components/format-picker-dialog";
import {
  PreviewHeader,
  PreviewNotice,
} from "@/components/viewer/PreviewHeader";
import { ResetMolvisDialog } from "@/components/viewer/ResetMolvisDialog";
import { SketchDocument } from "@/components/viewer/SketchDocument";
import {
  ModeRail,
  StructureInspector,
} from "@/components/viewer/StructureInspector";
import { TrajectoryTimeline } from "@/components/viewer/TrajectoryTimeline";
import { ViewerStatusOverlay } from "@/components/viewer/ViewerStatusOverlay";
import { ViewerToolbar } from "@/components/viewer/ViewerToolbar";
import { WeChatOpenBrowserBanner } from "@/components/viewer/WeChatOpenBrowserBanner";
import {
  bottomPanelDefaultSize,
  useWorkbenchBottomPanel,
  WorkbenchBottomPanel,
} from "@/components/viewer/WorkbenchBottomPanel";
import { useDevDemo } from "@/dev/useDevDemo";
import { BackendConnectionProvider } from "@/hooks/useBackendConnection";
import { useBackendStateSync } from "@/hooks/useBackendStateSync";
import { isEditingText } from "@/hooks/useCommandShortcuts";
import { useIsNarrow } from "@/hooks/useIsNarrow";
import { useMolvisUiState } from "@/hooks/useMolvisUiState";
import { useTheme } from "@/hooks/useTheme";
import {
  isReadonlySurface,
  type MolvisSurface,
  resolveChrome,
  useMountOpts,
} from "@/lib/mount-opts";

import { PluginDialogHost, useCommandPaletteHotkey } from "@/plugins";
import {
  COARSE_POINTER_INLINE_PANEL_BREAKPOINT,
  INLINE_PANEL_BREAKPOINT,
  SIDE_PANEL_DEFAULT,
  SIDE_PANEL_MAX,
  SIDE_PANEL_MIN,
} from "./lib/layout";
import MolvisWrapper from "./MolvisWrapper";
import { KeyboardShortcutsDialog } from "./ui/layout/KeyboardShortcutsDialog";
import { LeftShellProvider } from "./ui/layout/LeftShellContext";
import { StateSyncDialog } from "./ui/layout/StateSyncDialog";
import { CameraTrajectoryOverlay } from "./ui/modes/view/CameraTrajectoryOverlay";

// Compute pulls in molplot/Vega and a large catalog of result panels. It is
// closed by default, so keep that entire graph off the viewer's startup path.
const LeftSidebar = lazy(() =>
  import("./ui/layout/LeftSidebar").then((module) => ({
    default: module.LeftSidebar,
  })),
);

const useStyles = makeStyles({
  shell: {
    position: "relative",
    height: "100%",
    width: "100%",
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    paddingTop: "env(safe-area-inset-top)",
    paddingLeft: "env(safe-area-inset-left)",
    paddingRight: "env(safe-area-inset-right)",
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
  },
  workspace: { display: "flex", flexGrow: 1, minHeight: 0 },
  splits: { flex: 1, minWidth: 0 },
  viewer: { position: "relative", height: "100%", minHeight: 0 },
  group: { height: "100%" },
  canvas: {
    position: "relative",
    height: "100%",
    overflow: "hidden",
    backgroundColor: tokens.colorNeutralBackground2,
  },
  separator: {
    position: "relative",
    zIndex: 20,
    backgroundColor: tokens.colorNeutralStroke1,
    ":hover": { backgroundColor: tokens.colorBrandStroke1 },
    ...createFocusOutlineStyle(),
  },
  vertical: { width: tokens.strokeWidthThin },
  horizontal: { height: tokens.strokeWidthThin },
  overlay: {
    position: "absolute",
    right: tokens.spacingHorizontalM,
    top: "3.25rem",
    zIndex: 20,
  },
  hud: {
    pointerEvents: "none",
    position: "absolute",
    insetInline: 0,
    top: tokens.spacingVerticalS,
    zIndex: 20,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: tokens.spacingVerticalS,
    paddingInline: tokens.spacingHorizontalL,
    paddingBottom: `max(env(safe-area-inset-bottom), ${tokens.spacingVerticalS})`,
  },
  canvasColumn: {
    display: "flex",
    height: "100%",
    flexDirection: "column",
    "& > :first-child": { flex: 1, minHeight: 0 },
  },
  timeline: {
    pointerEvents: "auto",
    containerType: "inline-size",
    width: "100%",
    backgroundColor: tokens.colorNeutralBackground1,
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke1}`,
  },
  scrim: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    zIndex: 20,
    borderRadius: 0,
    backgroundColor: tokens.colorBackgroundOverlay,
    ":hover": { backgroundColor: tokens.colorBackgroundOverlay },
  },
});

// A notebook can deny storage. Resizing still works for the current mount.
const layoutStorage = {
  getItem(key: string) {
    try {
      const text = localStorage.getItem(key);
      if (text) {
        const layout: unknown = JSON.parse(text);
        if (
          layout &&
          typeof layout === "object" &&
          !Array.isArray(layout) &&
          Object.values(layout).every(
            (size) => typeof size === "number" && Number.isFinite(size),
          )
        )
          return text;
      }
    } catch {
      /* Unavailable or damaged layout. */
    }
    return null;
  },
  setItem(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* Storage is optional. */
    }
  },
};

export interface AppProps {
  /**
   * Called with the engine each time the viewer mounts one, and with `null`
   * when it is torn down (viewer reload). Hosts that speak to the engine
   * directly — the VS Code webview attaches its file/settings/save bridge
   * here — need the instance the page itself created.
   */
  onAppChange?: (app: Molvis | null) => void;
  /**
   * Called when the user asks for a different surface from inside the canvas.
   * The host owns the surface bit, so it must complete the round trip by
   * calling `MountedApp.setOpts({ surface })` — without that write-back the
   * affordance is inert. When no host supplies this, `mountMolvisApp`
   * composes a local fallback that patches the store directly.
   */
  onSurfaceChange?: (surface: MolvisSurface) => void;
  /**
   * Offered a drag's workspace URIs before the viewer reads `dataTransfer`.
   * Return `true` to claim it. See {@link MountHostOpts.onDropUris}.
   */
  onDropUris?: (uris: string[]) => boolean;
  /**
   * Test seam: replaces the 3D canvas so a test can assert layout and surface
   * continuity without booting Babylon and a WebGL context. No production
   * caller passes it; an injected canvas makes `reloadViewer` a no-op.
   */
  canvas?: ReactNode;
}

/**
 * Main page application shell for the MolVis viewer.
 *
 * When mounted with `surface: "canvas"`, all chrome is hidden and only the
 * 3D canvas is rendered (useful for embeds that supply their own UI).
 */

/** The 3D canvas: the workbench's main document, which cannot be closed. */
const STRUCTURE_DOCUMENT: WorkspaceDocument = {
  id: "structure",
  title: "3D structure",
  closable: false,
};

/** The 2D sketch, kept in step with the 3D scene, opened to its left. */
const SKETCH_DOCUMENT: WorkspaceDocument = {
  id: "sketch",
  title: "2D sketch",
  opensBeside: { reference: STRUCTURE_DOCUMENT.id, side: "left" },
};

const App: React.FC<AppProps> = ({
  onAppChange,
  onSurfaceChange,
  onDropUris,
  canvas,
}) => {
  const styles = useStyles();
  const { theme, providerTheme } = useTheme();
  const bottom = useWorkbenchBottomPanel();
  const opts = useMountOpts();
  const chrome = resolveChrome(opts);
  const canvasOnly =
    !chrome.topBar &&
    !chrome.leftSidebar &&
    !chrome.rightSidebar &&
    !chrome.statusBar &&
    !chrome.timeline;

  const [app, setAppState] = useState<Molvis | null>(null);
  const onAppChangeRef = useRef(onAppChange);
  onAppChangeRef.current = onAppChange;
  const setApp = useCallback((next: Molvis | null) => {
    setAppState(next);
    onAppChangeRef.current?.(next);
  }, []);

  // Host-supplied canvas colour (`mv.Stage(background="#FFFFFF")` or
  // `?background=`). Applied once, when the engine hands us the app; the
  // Style panel owns it from then on.
  useEffect(() => {
    if (!app) return;
    // A light read-only preview sits in a light report: paint the canvas with
    // the muted surface token instead of the default navy.
    const background =
      opts.background ??
      (isReadonlySurface(opts.surface) && theme === "light"
        ? providerTheme.colorNeutralBackground3
        : undefined);
    if (background) app.setBackgroundColor(background);
  }, [app, opts.background, opts.surface, theme, providerTheme]);
  const {
    currentMode,
    setCurrentMode,
    trajectoryLength,
    trajectoryExtent,
    hasStructure,
  } = useMolvisUiState(app);

  // Bind plugin runtime once the engine is ready; restore Settings plugins
  // and host-injected sources (VSCode molvis.plugins / Python plugins=).
  useEffect(() => {
    if (!app) return;
    let cancelled = false;
    const hostPlugins = opts.plugins ?? [];
    void import("@/plugins").then(
      ({ pluginManager, registerBuiltinModifierPanels }) => {
        if (cancelled) return;
        registerBuiltinModifierPanels();
        pluginManager.bindApp(app);
        void pluginManager.restore(hostPlugins);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [app, opts.plugins]);

  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const openFile = useRef<() => void>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  /**
   * Bumped to restart the viewer. Remounting MolvisWrapper disposes the
   * Babylon engine and builds a fresh one, which is what "reload" has to
   * mean here — `location.reload()` would reload the *host* page, and
   * MolVis usually lives inside someone else's (a notebook cell, a VSCode
   * webview).
   */
  const [viewerGeneration, setViewerGeneration] = useState(0);
  const reloadViewer = useCallback(() => {
    setApp(null);
    setViewerGeneration((n) => n + 1);
  }, [setApp]);
  const openCommandPalette = useCallback(() => {
    setCommandPaletteOpen(true);
  }, []);
  // The palette runs scene commands, so a read-only preview has none.
  useCommandPaletteHotkey(
    openCommandPalette,
    !canvasOnly && !isReadonlySurface(opts.surface),
  );
  // "Fullscreen" = hide all chrome (top bar, sidebars, status, timeline),
  // leaving only the 3D canvas. The canvas panel stays mounted so the engine
  // is never torn down; exit via the floating button or Esc.
  const [uiHidden, setUiHidden] = useState(false);
  const [sketchOpen, setSketchOpen] = useState(false);
  const bottomVisible = bottom.open && !uiHidden && !canvasOnly;
  const { defaultLayout: bottomLayout, onLayoutChanged: saveBottomLayout } =
    useDefaultLayout({
      id: "molvis-workbench",
      storage: layoutStorage,
      panelIds: bottomVisible ? ["viewer", "bottom"] : ["viewer"],
      onlySaveAfterUserInteractions: true,
    });
  // Wide layouts restore the original three-region work surface: Compute on
  // the left, canvas in the center, and mode tools on the right. Narrow hosts
  // keep the same two panels as edge drawers so the WebGL surface stays useful.
  const [rootRef, isNarrow] = useIsNarrow<HTMLDivElement>(
    INLINE_PANEL_BREAKPOINT,
    COARSE_POINTER_INLINE_PANEL_BREAKPOINT,
  );
  const [computeInlineOpen, setComputeInlineOpen] = useState(false);
  // Once requested, keep the lazy panel mounted so analysis inputs/results
  // survive close/reopen without making the initial page pay its bundle cost.
  const [computePanelLoaded, setComputePanelLoaded] = useState(false);
  // Tools inspector starts open on fine-pointer desktops; coarse-pointer
  // (phones / many tablets) keeps the canvas full-bleed until the user
  // pulls the drawer open.
  const [toolsInlineOpen, setToolsInlineOpen] = useState(() => {
    if (typeof window === "undefined" || !window.matchMedia) return true;
    return !window.matchMedia("(pointer: coarse)").matches;
  });
  const computePanelRef = useRef<HTMLElement>(null);
  const toolsPanelRef = useRef<HTMLElement>(null);
  const widths = useRef({
    compute: SIDE_PANEL_DEFAULT,
    tools: SIDE_PANEL_DEFAULT,
  });
  const updatePanelSize = (side: "compute" | "tools", size: PanelSize) => {
    if (size.inPixels > 0) {
      widths.current[side] = size.inPixels;
      const panel = side === "compute" ? computePanelRef : toolsPanelRef;
      panel.current?.style.setProperty(
        "--molvis-rail-width",
        `${size.inPixels}px`,
      );
    }
  };
  const setLeftOpen = useCallback((open: boolean) => {
    if (open) setComputePanelLoaded(true);
    setComputeInlineOpen(open);
  }, []);
  const setRightOpen = setToolsInlineOpen;

  const openLeftAdvancedPanel = useCallback(() => {
    setLeftOpen(true);
  }, [setLeftOpen]);

  const stateSync = useBackendStateSync(app, {
    readonly: isReadonlySurface(opts.surface),
  });
  const showInlineCompute =
    !uiHidden && !isNarrow && chrome.leftSidebar && computeInlineOpen;
  const showInlineTools =
    !uiHidden && !isNarrow && chrome.rightSidebar && toolsInlineOpen;
  const showTimeline =
    chrome.timeline && app !== null && trajectoryExtent.filmstripVisible;
  // P1: status is a canvas overlay, not a layout strip.
  const showStatusOverlay = !uiHidden && chrome.statusBar;

  // VS Code hosts own postMessage IO in vsc-ext (never reverse-depend on page).
  useDevDemo(app, setCurrentMode, opts);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "?" &&
        !e.ctrlKey &&
        !e.metaKey &&
        // A code editor is contenteditable, not an <input>: typing "?" there
        // must not open the help.
        !isEditingText(e.target)
      ) {
        setShortcutsOpen((prev) => !prev);
      }
      if (e.key === "Escape") {
        // Esc belongs to the canvas modes (clear selection, exit fence…) —
        // never close side panels from here. Only leave hidden-UI fullscreen,
        // which has no other pointer affordance.
        setUiHidden(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const handleModeChange = (mode: string) => {
    if (currentMode !== mode) {
      if (app) {
        app.setMode(mode);
      }
      setCurrentMode(mode);
    }
  };

  // The 3D canvas and the overlays drawn over it: the workbench's main
  // document, which stays mounted whatever surface or tab is shown.
  const structureView = (
    <>
      {canvas ?? (
        <MolvisWrapper
          key={viewerGeneration}
          openFile={openFile}
          linkOpen={linkOpen}
          onLinkOpenChange={setLinkOpen}
          onMount={setApp}
          onDropUris={onDropUris}
        />
      )}
      {isReadonlySurface(opts.surface) && (
        <PreviewNotice
          app={app}
          openWorkbench={() => onSurfaceChange?.("full")}
        />
      )}
      {uiHidden && <CameraTrajectoryOverlay app={app} />}
      {uiHidden && (
        <Tooltip relationship="label" content="Exit fullscreen">
          <Button
            className={styles.overlay}
            aria-label="Exit fullscreen"
            icon={<FullScreenMinimizeRegular />}
            onClick={() => setUiHidden(false)}
          />
        </Tooltip>
      )}
      {/*
                          Canvas surface has no chrome to click, so this is the
                          only way back. Reporting-only: the host owns the bit
                          and writes it back through `setOpts`. Without a
                          handler there is nothing to ask, so nothing renders.
                        */}
      {canvasOnly && !uiHidden && onSurfaceChange && (
        <Tooltip relationship="label" content="Show controls">
          <Button
            className={styles.overlay}
            aria-label="Show controls"
            icon={<PanelLeftRegular />}
            onClick={() => onSurfaceChange("full")}
          />
        </Tooltip>
      )}
      {showStatusOverlay && (
        <div className={styles.hud}>
          <ViewerStatusOverlay app={app} />
        </div>
      )}
    </>
  );
  const documents = sketchOpen
    ? [STRUCTURE_DOCUMENT, SKETCH_DOCUMENT]
    : [STRUCTURE_DOCUMENT];
  const renderDocument = (id: string): ReactNode =>
    id === SKETCH_DOCUMENT.id ? <SketchDocument app={app} /> : structureView;
  const closeDocument = (id: string) => {
    if (id === SKETCH_DOCUMENT.id) setSketchOpen(false);
  };

  return (
    <ErrorBoundary>
      <BackendConnectionProvider
        app={app}
        initial={{
          wsUrl: opts.wsUrl,
          token: opts.token,
          session: opts.session,
        }}
      >
        <FormatPickerProvider>
          <BondMappingPickerProvider>
            <LeftShellProvider onOpen={openLeftAdvancedPanel}>
              <section
                ref={rootRef}
                data-molvis-color-mode={theme}
                aria-label="MolVis molecular viewer"
                className={styles.shell}
                onContextMenu={(e) => e.preventDefault()}
              >
                {!uiHidden && !canvasOnly && <WeChatOpenBrowserBanner />}

                {!uiHidden &&
                  chrome.topBar &&
                  isReadonlySurface(opts.surface) && (
                    <PreviewHeader app={app} />
                  )}

                {!uiHidden &&
                  chrome.topBar &&
                  !isReadonlySurface(opts.surface) && (
                    <ViewerToolbar
                      app={app}
                      search={{
                        open: commandPaletteOpen,
                        onOpenChange: setCommandPaletteOpen,
                        onModeChange: handleModeChange,
                        onReload: reloadViewer,
                        onReset: () => setResetOpen(true),
                      }}
                      hasStructure={hasStructure}
                      sketchOpen={sketchOpen}
                      onToggleSketch={() => setSketchOpen((open) => !open)}
                      onOpenFile={() => openFile.current?.()}
                      onOpenLink={() => setLinkOpen(true)}
                      bottomOpen={bottom.open}
                      computeOpen={computeInlineOpen}
                      toolsOpen={toolsInlineOpen}
                      onToggleCompute={
                        chrome.leftSidebar
                          ? () => setLeftOpen(!computeInlineOpen)
                          : undefined
                      }
                      onToggleTools={
                        chrome.rightSidebar
                          ? () => setRightOpen(!toolsInlineOpen)
                          : undefined
                      }
                      onToggleBottom={
                        bottom.panels.length ? bottom.toggle : undefined
                      }
                      onToggleFullscreen={() => setUiHidden((v) => !v)}
                      // Preview embeds are under the 1280px sidebar breakpoint but
                      // have no side panels, so the header keeps export and reset.
                      narrow={
                        isNarrow && (chrome.leftSidebar || chrome.rightSidebar)
                      }
                    />
                  )}

                <div className={styles.workspace}>
                  <div className={styles.splits}>
                    <Group
                      orientation="vertical"
                      defaultLayout={bottomLayout}
                      onLayoutChanged={saveBottomLayout}
                    >
                      <Panel id="viewer" minSize="45%">
                        <div className={styles.viewer}>
                          <Group
                            orientation="horizontal"
                            className={styles.group}
                            onLayoutChanged={(layout) => {
                              if (layout.compute === 0) setLeftOpen(false);
                              if (layout.tools === 0) setRightOpen(false);
                            }}
                            resizeTargetMinimumSize={{ fine: 28, coarse: 44 }}
                          >
                            {showInlineCompute && (
                              <Panel
                                key="compute"
                                id="compute"
                                defaultSize={widths.current.compute}
                                minSize={SIDE_PANEL_MIN}
                                maxSize={SIDE_PANEL_MAX}
                                collapsible
                                collapsedSize={0}
                                groupResizeBehavior="preserve-pixel-size"
                                onResize={(size) =>
                                  updatePanelSize("compute", size)
                                }
                                aria-hidden="true"
                              />
                            )}

                            {showInlineCompute && (
                              <Separator
                                key="handle-compute"
                                aria-label="Resize compute panel"
                                className={mergeClasses(
                                  styles.separator,
                                  styles.vertical,
                                )}
                              />
                            )}

                            <Panel key="canvas" id="canvas" minSize={0}>
                              <div className={styles.canvasColumn}>
                                <div className={styles.canvas}>
                                  <Workspace
                                    aria-label="Documents"
                                    documents={documents}
                                    renderDocument={renderDocument}
                                    onCloseRequest={closeDocument}
                                    // One document needs no tab strip: the
                                    // 3D canvas stands alone until a sketch
                                    // opens beside it.
                                    tabs={
                                      documents.length > 1 &&
                                      !canvasOnly &&
                                      !isReadonlySurface(opts.surface) &&
                                      !uiHidden
                                    }
                                  />
                                </div>
                                {showTimeline && !uiHidden && (
                                  <div className={styles.timeline}>
                                    <TrajectoryTimeline
                                      app={app}
                                      totalFrames={trajectoryLength}
                                      indexComplete={
                                        trajectoryExtent.indexComplete
                                      }
                                      compact={isNarrow}
                                    />
                                  </div>
                                )}
                              </div>
                            </Panel>

                            {showInlineTools && (
                              <Separator
                                key="handle-tools"
                                aria-label="Resize tool panel"
                                className={mergeClasses(
                                  styles.separator,
                                  styles.vertical,
                                )}
                              />
                            )}

                            {showInlineTools && (
                              <Panel
                                key="tools"
                                id="tools"
                                defaultSize={widths.current.tools}
                                minSize={SIDE_PANEL_MIN}
                                maxSize={SIDE_PANEL_MAX}
                                collapsible
                                collapsedSize={0}
                                groupResizeBehavior="preserve-pixel-size"
                                onResize={(size) =>
                                  updatePanelSize("tools", size)
                                }
                                aria-hidden="true"
                              />
                            )}
                          </Group>

                          {isNarrow &&
                            ((chrome.leftSidebar && computeInlineOpen) ||
                              (chrome.rightSidebar && toolsInlineOpen)) && (
                              <Button
                                appearance="transparent"
                                aria-label="Close side panel"
                                onClick={() => {
                                  setLeftOpen(false);
                                  setRightOpen(false);
                                }}
                                className={styles.scrim}
                              />
                            )}

                          {chrome.leftSidebar && (
                            <WorkbenchSidePanel
                              drawer={isNarrow}
                              inlineWidth={`${widths.current.compute}px`}
                              label="Left panel"
                              open={!uiHidden && computeInlineOpen}
                              panelRef={computePanelRef}
                              side="left"
                            >
                              {computePanelLoaded && (
                                <Suspense
                                  fallback={
                                    <Spinner label="Loading compute tools…" />
                                  }
                                >
                                  <LeftSidebar
                                    app={app}
                                    onClose={() => setLeftOpen(false)}
                                  />
                                </Suspense>
                              )}
                            </WorkbenchSidePanel>
                          )}

                          {chrome.rightSidebar && (
                            <WorkbenchSidePanel
                              drawer={isNarrow}
                              inlineWidth={`${widths.current.tools}px`}
                              label="Right panel"
                              open={!uiHidden && toolsInlineOpen}
                              panelRef={toolsPanelRef}
                              side="right"
                            >
                              <StructureInspector
                                app={app}
                                currentMode={currentMode}
                                onClose={() => setRightOpen(false)}
                              />
                            </WorkbenchSidePanel>
                          )}
                        </div>
                      </Panel>
                      {bottomVisible && (
                        <Separator
                          aria-label="Resize bottom panel"
                          className={mergeClasses(
                            styles.separator,
                            styles.horizontal,
                          )}
                        />
                      )}
                      {bottomVisible && (
                        <Panel
                          id="bottom"
                          minSize={100}
                          maxSize="55%"
                          defaultSize={
                            bottomLayout?.bottom
                              ? `${bottomLayout.bottom}%`
                              : bottomPanelDefaultSize(bottom.active)
                          }
                        >
                          <WorkbenchBottomPanel app={app} state={bottom} />
                        </Panel>
                      )}
                    </Group>
                  </div>
                  {!uiHidden && chrome.rightSidebar && (
                    <ModeRail
                      app={app}
                      currentMode={currentMode}
                      onModeChange={(mode) => {
                        handleModeChange(mode);
                        setRightOpen(true);
                      }}
                    />
                  )}
                </div>

                <PluginDialogHost app={app} />

                <ResetMolvisDialog
                  open={resetOpen}
                  onOpenChange={setResetOpen}
                  onCleared={reloadViewer}
                />

                {!canvasOnly && (
                  <KeyboardShortcutsDialog
                    open={shortcutsOpen}
                    onOpenChange={setShortcutsOpen}
                  />
                )}

                <StateSyncDialog
                  open={stateSync.pending !== null}
                  feedback={stateSync.feedback}
                  onKeepLocal={stateSync.keepLocal}
                  onApplyBackend={() => void stateSync.applyBackend()}
                />
              </section>
            </LeftShellProvider>
          </BondMappingPickerProvider>
        </FormatPickerProvider>
      </BackendConnectionProvider>
    </ErrorBoundary>
  );
};

export default App;
