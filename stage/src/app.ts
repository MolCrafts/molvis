import { Color4, Engine, Tools } from "@babylonjs/core";
import { toRowIndex } from "@molcrafts/molvis-core";
import type { App } from "@molcrafts/molvis-core/app";
import {
  cropToContent,
  reencodeImage,
} from "@molcrafts/molvis-core/image-crop";
import type { Box, Frame } from "@molcrafts/molvis-core/molrs";
import { frameHasStructure } from "./analysis/requirements";
import { Artist } from "./artist";
import type {
  MaterialInput,
  MaterialStyle,
  MaterialTarget,
} from "./artist/material";
import {
  findRepresentation,
  type RepresentationId,
} from "./artist/representation";
import { StyleManager } from "./artist/style_manager";
import type { Theme } from "./artist/theme";
import { findVisualPreset, type VisualPresetId } from "./artist/visual_preset";
import {
  type CommandRegistry,
  commands,
  registerDefaultCommands,
  SelectAtomByIdCommand,
} from "./commands";
import { deleteSelectedCommand } from "./commands/delete_selected";
import { CommandManager } from "./commands/manager";
import { SetMaterialCommand } from "./commands/material";
import { SetVisualStyleCommand } from "./commands/representation";
import { commitSceneBox, restoreCommittedSceneBox } from "./commands/scene_box";
import { disposeComputeRuntime } from "./compute/runtime";
import { defaultMolvisConfig, type MolvisConfig } from "./config";
import { createMolvisDOM, registerWebComponents } from "./dom_helpers";
import { EventEmitter, type MolvisEventMap } from "./events";
import { FrameRenderScheduler } from "./frame_render_scheduler";
import { disposeLoadedFile } from "./io";
import { ModeManager, ModeType } from "./mode";
import { SelectMode } from "./mode/select";
import type { MenuItem, SceneHit } from "./mode/types";
import { ComputeBondsModifier } from "./modifiers/ComputeBondsModifier";
import { SelectModifier } from "./modifiers/SelectModifier";
import { OverlayManager } from "./overlays/overlay_manager";
import type { AtomAnchored, Overlay } from "./overlays/types";
import { ModifierPipeline, PipelineEvents } from "./pipeline";
import { applyAutoAttach, attachSimulationCell } from "./pipeline/auto_attach";
import {
  DataSource,
  type DataSourceOptions,
  MemoryDataSource,
} from "./pipeline/data_source";
import { DrawBondModifier } from "./pipeline/draw_bond";
import { primaryDataSource } from "./pipeline/empty_scene";
import type { PipelineEntry } from "./pipeline/entry";
import { type Modifier, ModifierCapability } from "./pipeline/modifier";
import { registerDefaultModifiers } from "./pipeline/modifier_registry";
import { generateNatoId, isSelectionProducer } from "./pipeline/nato_ids";
import { Session } from "./pipeline/session";
import type { FrameChangeKind, PipelineContext } from "./pipeline/types";
import { SelectionMask } from "./pipeline/types";
import { defaultSaveFile } from "./save_file";
import { SceneSession } from "./scene_session";
import {
  type MaterializedSceneFrame,
  materializeFrameFromScene,
} from "./scene_sync";
import {
  captureStructuralSelectionSnapshot,
  reconcileSelectionAfterStructuralUpdate,
} from "./selection_reconciler";
import { type MolvisSetting, Settings } from "./settings";
import { System } from "./system";
import {
  classifyFrameTransition,
  type FrameTransitionDecision,
  type FrameUpdateKind,
  resolvePlaybackChangeKind,
} from "./system/frame_diff";
import type { Trajectory } from "./system/trajectory";
import { GUIManager } from "./ui/manager";
import { logger } from "./utils/logger";
import { createRafCoalesce } from "./utils/raf_coalesce";
import { MOLVIS_VERSION } from "./version";
import { World } from "./world";

function asAtomAnchored(overlay: Overlay): AtomAnchored | null {
  const a = overlay as Partial<AtomAnchored>;
  return typeof a.getAnchorAtomId === "function" &&
    typeof a.syncToAtomPosition === "function"
    ? (a as AtomAnchored)
    : null;
}

export class MolvisApp implements App {
  // DOM elements
  private _container: HTMLElement;
  private _root: HTMLElement;
  private _canvas: HTMLCanvasElement;
  private _uiOverlay: HTMLElement;

  // Core components
  private _config: MolvisConfig;
  private _engine: Engine;
  private readonly _ownsEngine: boolean;
  private _world: World;
  private _system: System;
  // Optional: absent on the GUI-less ("semi-headless") construction path.
  private _modeManager?: ModeManager;
  private _guiManager?: GUIManager;
  private _isRunning = false;
  private _rendererReady = true;
  /** Keeps the drawing buffer in sync when the host container is resized. */
  private _resizeObserver: ResizeObserver | null = null;
  /** Coalesces ResizeObserver → resize during continuous layout (splitter drag). */
  private _resizeCoalesce: import("./utils/raf_coalesce").RafCoalesce | null =
    null;

  // Pipelines
  private _modifierPipeline: ModifierPipeline;
  private _currentFrame = 0;
  private _lastRenderedFrame: Frame | null = null;
  /**
   * Trajectory index `_lastRenderedFrame` was rendered at, or `null` when the
   * last render was not a trajectory frame (edit / RPC render) — the store
   * index seam (`Trajectory.sectionUpdates`) is consulted only with an index.
   */
  private _lastRenderedIndex: number | null = null;
  private _lastSelectionSet: Map<string, SelectionMask> = new Map();
  /**
   * Active selection producer id (Select-mode list row). Highlight and
   * default consumer scope mirror this producer — not a detached live set.
   */
  private _activeSelectionId: string | null = null;
  /** Serializes canvas → producer writes so overlapping clicks cannot race. */
  private _writeLiveInFlight: Promise<void> = Promise.resolve();
  private readonly _frameScheduler: FrameRenderScheduler;
  /** Scene / data-source orchestration (extracted from this façade). */
  private _sceneSession!: SceneSession;

  // Style System
  private _styleManager: StyleManager;

  // Command registry (Registry/RPC)
  readonly commands: CommandRegistry;

  // Command Manager (History/Undo/Redo)
  public readonly commandManager: CommandManager;

  // Artist (high-level drawing API)
  public readonly artist: Artist;

  // Events
  public readonly events = new EventEmitter<MolvisEventMap>();

  // Overlay system
  public readonly overlayManager: OverlayManager;

  // User settings (public API)
  public readonly settings: Settings;

  /**
   * Pluggable file-save handler. Override to integrate with host environment
   * (e.g. VSCode webview → postMessage → extension host → showSaveDialog).
   * Default: uses the File System Access API (showSaveFilePicker).
   */
  public saveFile: (blob: Blob, suggestedName: string) => Promise<void> =
    defaultSaveFile;

  constructor(
    container: HTMLElement | HTMLCanvasElement,
    config: MolvisConfig = {},
    setting?: Partial<MolvisSetting>,
  ) {
    this._config = defaultMolvisConfig(config);
    logger.info(`Molvis initializing (v${MOLVIS_VERSION})`);

    // Status bar ↔ log: same text (incl. progress %). Logger → native console.
    this.events.on("status-message", ({ text, type, progress }) => {
      const line =
        progress !== undefined && Number.isFinite(progress)
          ? `${text.trim()} ${Math.round(Math.max(0, Math.min(100, progress)))}%`
          : text.trim();
      if (!line) return;
      if (type === "error") {
        logger.error(line);
      } else if (type === "warning") {
        logger.warn(line);
      } else {
        logger.info(line);
      }
    });

    // Ensure default command/modifier registries are populated. Both are
    // idempotent; subsequent calls are no-ops.
    registerDefaultCommands();
    registerDefaultModifiers();

    const headless = this._config.gui === false;
    if (headless) {
      // Semi-headless: no DOM chrome, no web components, no sidebar GUI. The
      // caller provides the render surface (a possibly hidden/offscreen canvas)
      // either as the `container` arg or builds one for us. A detached root and
      // hidden overlay stand in so DOM-touching getters/methods stay total.
      this._canvas =
        container instanceof HTMLCanvasElement
          ? container
          : document.createElement("canvas");
      const root = document.createElement("div");
      if (!(container instanceof HTMLCanvasElement)) {
        root.appendChild(this._canvas);
      }
      this._root = root;
      this._container =
        container instanceof HTMLCanvasElement ? root : container;
      this._uiOverlay = document.createElement("div");
      this._uiOverlay.style.display = "none";
    } else {
      // Register Web Components & create DOM
      this._container = container;
      registerWebComponents();
      const dom = createMolvisDOM(this._container, this._config);
      this._root = dom.root;
      this._canvas = dom.canvas;
      this._uiOverlay = dom.uiOverlay;
    }

    // Core owns resize: observe the mount container so every host
    // (demo, page, vsc-ext, <molvis-viewer>) gets a correct drawing buffer
    // without wiring ResizeObserver themselves.
    if (typeof ResizeObserver !== "undefined") {
      this._resizeCoalesce = createRafCoalesce(() => {
        this.resize();
      });
      this._resizeObserver = new ResizeObserver(() => {
        // One engine.resize per frame while the host splitters drag.
        this._resizeCoalesce?.schedule();
      });
      this._resizeObserver.observe(this._container);
    }

    // Initialize Babylon engine — reuse an injected engine when provided
    // (headless/testing, e.g. NullEngine), else create a WebGL engine.
    this._engine =
      this._config.engine ??
      new Engine(
        this._canvas,
        this._config.canvas?.antialias ?? true,
        {
          preserveDrawingBuffer:
            this._config.canvas?.preserveDrawingBuffer ?? true,
          stencil: this._config.canvas?.stencil ?? true,
          alpha: this._config.canvas?.alpha ?? false,
        },
        true,
      );
    if (!headless) this._engine.canvasTabIndex = 0;
    this._ownsEngine =
      this._config.engine === undefined ||
      this._config.engineOwnership !== "external";

    // Initialize World
    this._world = new World(this._canvas, this._engine, this);

    // Initialize Style Manager (before ModeManager)
    this._styleManager = new StyleManager(this._world.scene);

    // Initialize Overlay Manager
    this.overlayManager = new OverlayManager(this._world.scene);

    // Initialize settings
    this.settings = new Settings(this, setting);

    // Initialize System
    this._system = new System(this.events);

    // Initialize GUI + interaction modes — skipped entirely when headless.
    // The render core above (engine, world, scene, pipeline, artist) is all a
    // semi-headless consumer needs for snapshots/animations.
    if (!headless) {
      // Initialize GUI
      this._guiManager = new GUIManager(this._container, this, this._config);
      this._guiManager.mount();

      // Initialize default mode (View mode)
      this._modeManager = new ModeManager(this);
      this._modeManager.switch_mode(ModeType.View);
      this._world.setMode(this._modeManager);
    }

    // Initialize modifier pipeline
    this._modifierPipeline = new ModifierPipeline();

    // Initialize Artist (Drawing Logic)
    this.artist = new Artist({ app: this });

    // Initialize command registry (use shared singleton)
    this.commands = commands;

    // Initialize Command Manager
    this.commandManager = new CommandManager(this);

    // Coalescing scheduler for trajectory-frame renders (latest-wins).
    this._frameScheduler = new FrameRenderScheduler(
      (forceFull) => this.renderActiveTrajectoryFrame(forceFull),
      (error) => logger.error("Failed to render trajectory frame", error),
    );

    this._sceneSession = new SceneSession({
      artist: this.artist,
      commandManager: this.commandManager,
      pipeline: this._modifierPipeline,
      system: this._system,
      isRunning: () => this._isRunning,
      setFrameIndex: (index) => {
        this._currentFrame = index;
      },
      clearLastRenderedFrame: () => {
        this._lastRenderedFrame = null;
        this._lastRenderedIndex = null;
      },
      renderActiveTrajectoryFrame: (forceFull) =>
        this.renderActiveTrajectoryFrame(forceFull),
      applyPipeline: (opts) => this.applyPipeline(opts),
    });

    // Boot: empty pipeline + length-1 system trajectory. User adds a Source
    // via Open / Stream; composition with zero sources yields an empty Frame.
    this._sceneSession.bootstrapEmptyPrimary();
    this._currentFrame = this._system.trajectory.currentIndex;

    // Wire scene-level dirty tracking to event bus
    this._world.sceneIndex.onDirtyChange = (isDirty: boolean) => {
      this.events.emit("dirty-change", isDirty);
    };

    // Named pipeline selections only — never touch SelectionManager / highlighter
    // here. Meshes are still mid-rebuild; painting highlight now saves the wrong
    // "original" colors and permanently tints the scene cyan.
    this._modifierPipeline.on(PipelineEvents.COMPUTED, ({ context }) => {
      this._lastSelectionSet = new Map(context.selectionSet);
    });

    this._modifierPipeline.on(PipelineEvents.ENTRY_REMOVED, ({ entry }) => {
      if (entry.id === this._activeSelectionId) {
        this.activateSelection(this.nextSelectionProducerId(entry.id));
      }
    });

    if (!headless) {
      this.events.on("frame-rendered", ({ frame }) => {
        const atoms = frame.has("atoms") ? frame.get("atoms").nRows : 0;
        const bonds = frame.has("bonds") ? frame.get("bonds").nRows : 0;
        this._canvas.setAttribute(
          "aria-description",
          atoms
            ? `${atoms} atoms, ${bonds} bonds. Frame ${this.currentFrame + 1}.`
            : "No structure loaded.",
        );
      });
    }
    // Sync atom-anchored overlays from SceneIndex (canvas positions), not HEAD.
    this.events.on("frame-rendered", () => {
      this._syncAnchoredOverlays();
    });
  }

  // Getters
  get canvas(): HTMLCanvasElement {
    return this._canvas;
  }

  get world(): World {
    return this._world;
  }

  get scene() {
    return this._world.scene;
  }

  get mode() {
    return this._world.mode;
  }

  get modifierPipeline(): ModifierPipeline {
    return this._modifierPipeline;
  }

  /** Post-compose wrap gate — fold atom columns into `frame.box` when on. */
  get wrapEnabled(): boolean {
    return this._modifierPipeline.wrapEnabled;
  }

  setWrapEnabled(enabled: boolean): void {
    this._modifierPipeline.setWrapEnabled(enabled);
  }

  /** Named selections from the last pipeline run. */
  get selectionSet(): ReadonlyMap<string, SelectionMask> {
    return this._lastSelectionSet;
  }

  get styleManager(): StyleManager {
    return this._styleManager;
  }

  get gui(): GUIManager {
    if (!this._guiManager) {
      throw new Error("GUI is not available on a headless (gui:false) app");
    }
    return this._guiManager;
  }

  /**
   * The stage's own chrome when this app has any, else `undefined`.
   *
   * The nullable twin of {@link gui}: for code where the GUI is an optional
   * enhancement (the load flow's fallback bond-column picker) rather than a
   * requirement, so a headless app takes the other branch instead of
   * throwing.
   */
  get guiIfMounted(): GUIManager | undefined {
    return this._guiManager;
  }

  get rootContainer(): HTMLElement {
    return this._root;
  }

  get uiContainer(): HTMLElement {
    return this._uiOverlay;
  }

  get mountPoint(): HTMLElement {
    return this._container;
  }

  get config(): MolvisConfig {
    return this._config;
  }

  get displaySize(): { width: number; height: number } {
    const rect = this._root.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  }

  get renderResolution(): { width: number; height: number } {
    return { width: this._canvas.width, height: this._canvas.height };
  }

  get pixelRatio(): number {
    const size = this.displaySize;
    if (size.width === 0) return 1;
    return this._canvas.width / size.width;
  }

  get isRunning(): boolean {
    return this._isRunning;
  }

  get rendererReady(): boolean {
    return this._rendererReady;
  }

  get currentFrame(): number {
    return this._currentFrame;
  }

  set currentFrame(value: number) {
    this._currentFrame = value;
  }

  get frame(): Frame | null {
    return this._system.frame;
  }

  get system(): System {
    return this._system;
  }

  // Public methods
  /**
   * Execute a command by name.
   * @param name Command name
   * @param args Command arguments
   * @returns Promise if command is async, void otherwise
   */
  public execute<A, R = unknown>(name: string, args: A): R | Promise<R> {
    return this.commands.execute(name, this, args);
  }

  public async pickAtPointer(
    pointerX: number,
    pointerY: number,
  ): Promise<SceneHit> {
    return this._world.picker.pick(pointerX, pointerY);
  }

  public resolveContextMenuItems(context: {
    menuId: string;
    hit: SceneHit | null;
    items: readonly MenuItem[];
  }): MenuItem[] {
    const builder = this._config.ui?.contextMenu?.buildItems;
    if (!builder) {
      return [...context.items];
    }

    try {
      return builder({
        app: this,
        menuId: context.menuId,
        hit: context.hit,
        items: [...context.items],
      });
    } catch (error) {
      logger.error("Failed to customize context menu", error);
      return [...context.items];
    }
  }

  public async start(): Promise<void> {
    if (this._isRunning) return;

    this._isRunning = true;
    this._world.start();

    // Render the initial frame so mesh layers are registered and
    // edit-mode can draw into an empty scene.
    await this.renderActiveTrajectoryFrame(true);

    logger.info("Molvis started successfully");
  }

  public stop(): void {
    if (!this._isRunning) return;
    this._isRunning = false;
    this._world.stop();
    logger.info("Molvis stopped successfully");
  }

  public resize = (): void => {
    // Let Babylon's engine.resize() read the canvas CSS size and update the
    // drawing-buffer dimensions internally.  Manually setting canvas.width /
    // canvas.height *before* the engine does it clears the bitmap and causes a
    // visible flash during continuous resize (e.g. dragging a splitter).
    this._world.resize();
  };

  public setSize(displayWidth: number, displayHeight: number): void {
    this._root.style.width = `${displayWidth}px`;
    this._root.style.height = `${displayHeight}px`;
    this.resize();
  }

  public setRenderResolution(renderWidth: number, renderHeight: number): void {
    this._canvas.width = renderWidth;
    this._canvas.height = renderHeight;
    this._world.resize();
  }

  public enableFitContainer(enabled: boolean): void {
    if (enabled) {
      this._root.style.width = "100%";
      this._root.style.height = "100%";
    }
    this.resize();
  }

  /**
   * Commit the working tree (SceneIndex edit pool) into molrs HEAD
   * ({@link System.frame} + pipeline primary DataSource). Like `git commit`.
   *
   * Writes the built frame into System HEAD + the pipeline primary DataSource
   * (creates a memory primary when the pipeline is still empty), rebinds meta
   * so hover / pick keep resolving atom info, auto-attaches Draw modifiers
   * when structure appears for the first time, and rebuilds the GPU scene.
   */
  public async commitScene(
    options:
      | boolean
      | { preserveLiveSelection?: boolean; selectAtomIds?: number[] } = {},
  ): Promise<void> {
    const pendingPick = options === true;
    const { selectAtomIds, preserveLiveSelection } =
      typeof options === "boolean" ? {} : options;
    if (selectAtomIds) {
      SelectAtomByIdCommand.validate(this._world.sceneIndex, selectAtomIds);
    }
    const built = this.materializeSceneCommit(pendingPick, !!selectAtomIds);
    if (!built) {
      if (selectAtomIds) this.execute("select_atoms", { ids: selectAtomIds });
      return;
    }
    await this.installSceneFrame(built.frame, {
      pendingPick,
      preserveLiveSelection,
      selectAtomIds: selectAtomIds?.map((id) => {
        const row = built.atomIdToFrameIndex.get(id);
        if (row === undefined) throw new RangeError(`Missing scene atom ${id}`);
        return row;
      }),
    });
  }

  private materializeSceneCommit(
    pendingPick: boolean,
    replacingSelection = false,
  ): MaterializedSceneFrame | undefined {
    // HEAD holds the scene's cell (`SetSceneBoxCommand`: draw_box, a placed
    // frame's box); the committed frame inherits it from `sourceFrame`.
    const sourceFrame = this._system.frame;
    if (!sourceFrame) return;
    const built = materializeFrameFromScene(this._world.sceneIndex, {
      sourceFrame,
    });
    const { atomIdToFrameIndex, bondIdToFrameIndex } = built;

    // Remap live canvas selection through dense re-index before dropping
    // the edit pool. Keep the original array when no ids moved or vanished.
    const remap = (
      ids: readonly number[],
      rows: ReadonlyMap<number, number>,
    ) =>
      ids.every((id) => rows.get(id) === id)
        ? ids
        : ids.map((id) => rows.get(id)).filter((row) => row !== undefined);
    const sm = this._world.selectionManager;
    const prevAtoms = [...sm.getSelectedAtomIds()];
    const prevBonds = [...sm.getSelectedBondIds()];
    const atoms = remap(prevAtoms, atomIdToFrameIndex);
    const bonds = remap(prevBonds, bondIdToFrameIndex);
    if (!replacingSelection && (atoms !== prevAtoms || bonds !== prevBonds)) {
      sm.apply({ type: "replace", atoms, bonds });
    }

    // The live highlight includes implicit bonds and the result of the
    // operation. An ordinary save must remap the producer's own operands.
    if (!pendingPick) {
      const active = this._modifierPipeline
        .modifiers()
        .find((m) => m.id === this._activeSelectionId);
      if (
        active instanceof SelectModifier &&
        Array.isArray(active.selectionSource)
      ) {
        const source = remap(active.selectionSource, atomIdToFrameIndex);
        const explicit = remap(active.selectedBondIds, bondIdToFrameIndex);
        if (
          source !== active.selectionSource ||
          explicit !== active.selectedBondIds
        ) {
          active.setManualSelection(source, explicit, active.mode);
        }
      }
    }

    commitSceneBox(this);
    return built;
  }

  /** Install a scene commit or the frame retained by its undo history. */
  private async installSceneFrame(
    saved: Frame,
    {
      pendingPick,
      preserveLiveSelection,
      selectAtomIds,
      restoreEdits,
    }: {
      pendingPick?: boolean;
      preserveLiveSelection?: boolean;
      selectAtomIds?: number[];
      restoreEdits?: () => void;
    },
  ): Promise<void> {
    const active = this._modifierPipeline
      .modifiers()
      .find((m) => m.id === this._activeSelectionId);
    // A canvas write replaces a manual region. Ordinary saves must retain
    // its operation and explicit bonds, even when more bonds are highlighted.
    const manual = active instanceof SelectModifier && active.isManual;
    if (pendingPick && manual) {
      const sm = this._world.selectionManager;
      active.setManualSelection(
        [...sm.getSelectedAtomIds()],
        [...sm.getSelectedBondIds()],
      );
    }
    const needsRebuild = this.installSceneFrameToHead(saved);
    // Publish the replacement only after the scene uses dense IDs.
    if (selectAtomIds) this.execute("select_atoms", { ids: selectAtomIds });
    if (needsRebuild) {
      await this.applyPipeline({
        changeKind: "full",
        preserveLiveSelection:
          preserveLiveSelection || !!selectAtomIds || pendingPick || manual,
        restoreEdits,
      });
    } else if (restoreEdits) {
      this._world.sceneIndex.topology.clear();
      restoreEdits();
      this.artist.applySceneIndexToMeshes();
    }
  }

  /** Install HEAD synchronously so a pending pick can be stored before redraw. */
  private installSceneFrameToHead(saved: Frame): boolean {
    this._system.updateCurrentFrame(saved);
    let primary = primaryDataSource(this._modifierPipeline);
    // Sketch/edit on an empty pipeline: install a memory primary so commit
    // has a composition head (user-facing name stays "Memory Source").
    if (!primary) {
      const atomCount = saved.has("atoms") ? saved.get("atoms").nRows : 0;
      if (atomCount > 0) {
        const ds = new MemoryDataSource(saved, {
          sourceType: "backend",
          filename: "Scene",
        });
        this._modifierPipeline.addSource(ds);
        this._system.trajectory = ds.trajectory;
        primary = ds;
      }
    }
    // When System already shares the primary DS trajectory,
    // updateCurrentFrame already mutated that trajectory.
    // Only rewrite a *separate* memory primary (e.g. after load swap).
    if (
      primary &&
      primary.trajectory !== this._system.trajectory &&
      primary instanceof MemoryDataSource &&
      primary.frameCount === 1
    ) {
      primary.trajectory.replaceFrame(0, saved);
    }

    // Point meta at the committed frame and drop the edit overlay so
    // hover/pick resolve through the dense HEAD layout (0..N-1). Without
    // this, edit-pool IDs and GPU thin-instance indices can drift after
    // the next pipeline rebuild and atom info goes blank.
    this._world.sceneIndex.metaRegistry.atoms.setFrame(saved);
    this._world.sceneIndex.metaRegistry.atoms.edits.clear();
    this._world.sceneIndex.metaRegistry.bonds.setFrame(saved);
    this._world.sceneIndex.metaRegistry.bonds.edits.clear();

    const atomCount = saved.has("atoms") ? saved.get("atoms").nRows : 0;
    if (atomCount > 0 && primary) {
      const hadDraw = this._modifierPipeline
        .modifiers()
        .some((m) => m.capabilities.has(ModifierCapability.Draws));
      if (!hadDraw) {
        applyAutoAttach(this._modifierPipeline, saved, undefined, primary);
      } else {
        // A cell drawn or placed into a scene that had none.
        attachSimulationCell(this._modifierPipeline, saved, primary);
      }
      return true;
    }
    return false;
  }

  /**
   * Discard working-tree edits and restore the scene from committed HEAD
   * (`system.frame`), like `git checkout -- .`. Clears command history.
   * Empty HEAD clears the artist meshes / scene index.
   *
   * A scene-cell change (draw_box, a boxed placement) writes HEAD's cell at
   * once, so discard first puts back the cell of the last commit.
   */
  public discardScene(): void {
    restoreCommittedSceneBox(this);
    const frame = this._system.frame;
    if (frameHasStructure(frame)) {
      // Force pipeline path so Draw modifiers rebuild GPU state from HEAD.
      void this.applyPipeline({ fullRebuild: true }).catch((error) => {
        logger.error("discardScene applyPipeline failed", error);
      });
    } else {
      // artist.clear() already clears the scene index and re-registers
      // empty atom/bond layers. A second sceneIndex.clear() would leave
      // getAtomState() null so progressive draws fail until the next
      // full replaceScene.
      this.artist.clear();
    }
    this.commandManager.clearHistory();
    this._world.sceneIndex.markAllSaved();
  }

  /**
   * Capture the current viewport as a data URL.
   * Uses BabylonJS render-target screenshot for consistent quality.
   *
   * `autoCrop` trims the output to the tight bounding box of non-transparent
   * pixels and implies `transparentBackground: true` (the alpha channel is the
   * scan source).
   */
  public async screenshot(options?: {
    width?: number;
    height?: number;
    transparentBackground?: boolean;
    format?: "png" | "webp";
    autoCrop?: boolean;
    cropPadding?: number;
    quality?: number;
  }): Promise<string> {
    const width = options?.width ?? this._canvas.width;
    const height = options?.height ?? this._canvas.height;
    const format = options?.format ?? "png";
    const autoCrop = options?.autoCrop ?? false;
    const transparent = autoCrop || (options?.transparentBackground ?? false);
    const savedAlpha = this._world.scene.clearColor.a;

    if (transparent) {
      this._world.scene.clearColor.a = 0;
    }

    try {
      const activeCamera = this._world.scene.activeCamera;
      if (!activeCamera) {
        throw new Error("Cannot capture screenshot without an active camera");
      }
      const raw = await Tools.CreateScreenshotUsingRenderTargetAsync(
        this._engine,
        activeCamera,
        { width, height },
        "image/png",
        4, // MSAA samples: the offscreen target is not the antialiased canvas
        true,
      );
      const needsPostProcess = autoCrop || format !== "png";
      if (!needsPostProcess) return raw;

      const mimeType = format === "webp" ? "image/webp" : "image/png";
      if (autoCrop) {
        return await cropToContent(raw, {
          padding: options?.cropPadding ?? 8,
          mimeType,
          quality: options?.quality ?? 0.92,
        });
      }
      return await reencodeImage(raw, mimeType, options?.quality ?? 0.92);
    } finally {
      if (transparent) {
        this._world.scene.clearColor.a = savedAlpha;
      }
    }
  }

  /**
   * Copy a PNG screenshot of the current viewport to the system clipboard.
   *
   * The `ClipboardItem` is built from a Blob *promise* so the browser keeps the
   * user-gesture activation alive across the async screenshot render — the
   * pattern Chromium requires for `navigator.clipboard.write` to succeed from a
   * menu click. Throws if the async clipboard image API is unavailable; the
   * caller surfaces that as a status message.
   */
  public async copyScreenshotToClipboard(): Promise<void> {
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
      throw new Error("Clipboard image API is unavailable in this environment");
    }
    const blob = this.screenshot({ format: "png" }).then((dataUrl) =>
      fetch(dataUrl).then((response) => response.blob()),
    );
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  }

  /**
   * Render a deterministic turntable rotation around the current scene and
   * return one captured frame per step as a data URL.
   *
   * The camera orbits through a dedicated render camera (see
   * {@link CameraAnimator}), so the user's interactive view is never disturbed.
   * Frame count is `round(duration * fps)` and stepping is counter-driven, so
   * the output is reproducible and independent of the live frame rate. Core
   * emits only image data URLs; GIF/WebM encoding lives in the frontend.
   */
  public async exportTurntable(opts: {
    duration: number;
    fps: number;
    revolutions?: number;
    polarAngle?: number;
    width?: number;
    height?: number;
    transparentBackground?: boolean;
    format?: "png" | "webp";
  }): Promise<string[]> {
    return this._world.cameraAnimator.renderFrames(
      {
        duration: opts.duration,
        fps: opts.fps,
        revolutions: opts.revolutions,
        polarAngle: opts.polarAngle,
      },
      () =>
        this.screenshot({
          width: opts.width,
          height: opts.height,
          transparentBackground: opts.transparentBackground,
          format: opts.format,
        }),
    );
  }

  /**
   * Follow atom-anchored overlays from SceneIndex meta (canvas positions).
   * Frame HEAD may lag uncommitted edits; mismatch → skip that overlay.
   */
  private _syncAnchoredOverlays(): void {
    if (this.overlayManager.size === 0) return;
    const atoms = this._world.sceneIndex.metaRegistry.atoms;

    for (const overlay of this.overlayManager.list()) {
      const anchored = asAtomAnchored(overlay);
      if (!anchored) continue;
      const atomId = anchored.getAnchorAtomId();
      if (atomId < 0) continue;
      const meta = atoms.getMeta(atomId);
      if (!meta) {
        logger.warn(
          `anchored overlay ${overlay.id}: atom ${atomId} not on canvas`,
        );
        continue;
      }
      anchored.syncToAtomPosition(
        meta.position.x,
        meta.position.y,
        meta.position.z,
      );
    }
  }

  /**
   * Snap a freshly-added overlay onto its anchor atom on the canvas
   * (SceneIndex). Commands that create anchored overlays should call this
   * once after ``overlayManager.add`` so the mark is positioned
   * synchronously instead of waiting on the next render cycle.
   */
  public syncAnchoredOverlay(overlay: Overlay): void {
    const anchored = asAtomAnchored(overlay);
    if (!anchored) return;
    const atomId = anchored.getAnchorAtomId();
    if (atomId < 0) return;
    const meta = this._world.sceneIndex.metaRegistry.atoms.getMeta(atomId);
    if (!meta) {
      throw new Error(
        `syncAnchoredOverlay: atom ${atomId} is not on the canvas (SceneIndex)`,
      );
    }
    anchored.syncToAtomPosition(
      meta.position.x,
      meta.position.y,
      meta.position.z,
    );
  }

  public destroy(): void {
    this.stop();
    this.mode?.finish();
    this._resizeCoalesce?.cancel();
    this._resizeCoalesce = null;
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;
    disposeLoadedFile(this);
    // Full pipeline teardown — disposes every DataSource (streaming
    // trajectories / workers), runs Session.onRemoved (WebSocket), and
    // clears modifier observers. Source-only dispose left Sessions alive.
    this._modifierPipeline.clear();
    disposeComputeRuntime();
    this.overlayManager.dispose();
    this._guiManager?.unmount();
    this._lastRenderedFrame = null;
    this._lastRenderedIndex = null;
    this._world.dispose();
    if (this._ownsEngine) this._engine.dispose();

    if (this._root.parentElement) {
      this._root.parentElement.removeChild(this._root);
    }

    logger.info("Molvis destroyed and cleaned up");
  }

  public setMode(mode: string): void {
    // ModeType values ARE the canonical mode strings ("view", "select", …).
    // Compare string literals (not Object.values / shared arrays / enum
    // members): under the vsc-ext dual-runtime split those bindings can be
    // null when the module is evaluated on the non-owning runtime.
    // Plugin modes (registered via {@link ModeManager.registerPluginMode})
    // are accepted as any other non-empty string the manager knows.
    if (!this._modeManager) return; // headless: no interaction modes
    if (
      mode === "view" ||
      mode === "select" ||
      mode === "edit" ||
      mode === "measure" ||
      mode === "manipulate"
    ) {
      this._modeManager.switch_mode(mode);
      return;
    }
    if (this._modeManager.listPluginModes().includes(mode)) {
      this._modeManager.switch_mode(mode);
      return;
    }
    logger.warn(`Unknown mode: ${mode}`);
  }

  /**
   * Mode manager (interaction modes). Undefined on headless apps.
   * Plugins register custom modes through this handle.
   */
  get modeManager(): ModeManager | undefined {
    return this._modeManager;
  }

  /**
   * Enter fence (lasso) selection mode. Disables camera, enables drawing.
   * Only works when in Select mode.
   */
  public enterFenceSelect(): void {
    const mode = this._world.mode;
    if (mode instanceof SelectMode) {
      mode.enterFenceMode();
    }
  }

  /**
   * Exit fence selection mode. Re-enables camera.
   */
  public exitFenceSelect(): void {
    const mode = this._world.mode;
    if (mode instanceof SelectMode) {
      mode.exitFenceMode();
    }
  }

  /**
   * @deprecated Prefer {@link writeLiveSelectionToActive}. Kept so older
   * hosts that “push live → pipeline” still write the active region.
   */
  public async confirmPendingSelection(): Promise<void> {
    await this.writeLiveSelectionToActive();
  }

  /** Clear active region content (mask empty); keep the list row. */
  public clearPendingSelection(): void {
    void this.clearActiveSelectionContent();
  }

  /** Live selected atom count (SelectionManager). */
  public get pendingAtomCount(): number {
    return this._world.selectionManager.getSelectedAtomIds().size;
  }

  /** Active selection-producer id, or null when no list row is active. */
  get activeSelectionId(): string | null {
    return this._activeSelectionId;
  }

  /** Selection producers currently in the pipeline (list rows). */
  listSelectionProducers(): Modifier[] {
    return this._modifierPipeline.modifiers().filter(isSelectionProducer);
  }

  /**
   * Make `id` the active region and project its mask into the canvas
   * highlight. Pass `null` to deactivate (clear highlight).
   */
  activateSelection(id: string | null): void {
    if (id !== null) {
      const mod = this._modifierPipeline.modifiers().find((m) => m.id === id);
      if (!mod || !isSelectionProducer(mod)) {
        id = null;
      }
    }
    if (this._activeSelectionId === id) {
      if (id) this.syncHighlightFromActive();
      return;
    }
    this._activeSelectionId = id;
    if (id) {
      this.syncHighlightFromActive();
    } else {
      this._world.selectionManager.apply({ type: "clear" });
    }
    this.events.emit("active-selection-change", { id });
  }

  /**
   * Create an empty manual SelectModifier, append it, activate it.
   * Returns the new producer id.
   */
  createManualSelection(
    atoms: readonly number[] = [],
    bonds: readonly number[] = [],
  ): string {
    const existing = new Set(
      this._modifierPipeline.modifiers().map((m) => m.id),
    );
    const id = generateNatoId(existing);
    const mod = new SelectModifier(id, [...atoms], "replace", [...bonds]);
    // The pipeline replaces the constructor id. A session already holds the
    // first NATO name, so the stored id is not `id`.
    this._modifierPipeline.addModifier(mod);
    this._activeSelectionId = mod.id;
    this.events.emit("active-selection-change", { id: mod.id });
    return mod.id;
  }

  /**
   * Project `selectionSet[active]` (plus SelectModifier bonds) into
   * SelectionManager. When there is no active region, leave SM alone
   * (pipeline recompute must not clobber an orphan live highlight).
   * Explicit {@link activateSelection}(null) clears highlight.
   */
  syncHighlightFromActive(frame?: Frame | null): void {
    const sm = this._world.selectionManager;
    const id = this._activeSelectionId;
    if (!id) return;

    const mask = this._lastSelectionSet.get(id);
    const mod = this._modifierPipeline.modifiers().find((m) => m.id === id);
    const color = mod?.highlightColor ?? null;

    const explicitBonds =
      mod instanceof SelectModifier ? [...mod.selectedBondIds] : [];

    if (mod instanceof SelectModifier && !mask && mod.isManual) {
      const src = mod.selectionSource;
      if (Array.isArray(src)) {
        sm.setHighlightColor(color);
        sm.apply({ type: "replace", atoms: src, bonds: explicitBonds });
        return;
      }
    }

    const atoms = mask ? mask.getIndices() : [];
    // Highlight bonds whose both endpoints are selected so an atom selection
    // carries its backbone/connectivity, not only manual bond picks.
    const bonds = mergeBonds(explicitBonds, this.bondsWithinMask(mask, frame));
    // Rebuilding unchanged manual highlights must not publish a new revision.
    if (
      frame &&
      mod instanceof SelectModifier &&
      mod.isManual &&
      !sm.hasExpressionSelectionContext()
    ) {
      const live = sm.getState();
      if (
        live.highlightColor === color &&
        live.atoms.size === atoms.length &&
        live.bonds.size === bonds.length &&
        atoms.every((id) => live.atoms.has(id)) &&
        bonds.every((id) => live.bonds.has(id))
      )
        return;
    }
    sm.setHighlightColor(color);
    sm.apply({ type: "replace", atoms, bonds });
  }

  /**
   * Bond rows whose both `atomi`/`atomj` endpoints fall inside the atom mask.
   * Uses the given (computed) frame when available so multi-source / modified
   * frames resolve against what is actually rendered; falls back to the live
   * system frame.
   */
  private bondsWithinMask(
    mask: SelectionMask | undefined,
    frame?: Frame | null,
  ): number[] {
    if (!mask) return [];
    const bondsFrame = frame ?? this._system.frame;
    if (!bondsFrame?.has("bonds")) return [];
    const bonds = bondsFrame.get("bonds");
    const iCol = bonds.view("atomi") as BigUint64Array;
    const jCol = bonds.view("atomj") as BigUint64Array;
    if (!iCol || !jCol) return [];
    const result: number[] = [];
    for (let b = 0; b < bonds.nRows; b++) {
      if (
        mask.isSelected(toRowIndex(iCol[b])) &&
        mask.isSelected(toRowIndex(jCol[b]))
      ) {
        result.push(b);
      }
    }
    return result;
  }

  /**
   * Ensure there is an active **manual** SelectModifier ready for canvas
   * edits. Expression / derived actives are forked into a new manual region
   * so the expression producer stays intact.
   */
  ensureEditableActiveSelection(): string {
    const id = this._activeSelectionId;
    if (id) {
      const mod = this._modifierPipeline.modifiers().find((m) => m.id === id);
      if (mod instanceof SelectModifier && mod.isManual) {
        return id;
      }
      const sm = this._world.selectionManager;
      let atoms = [...sm.getSelectedAtomIds()].sort((a, b) => a - b);
      const bonds = [...sm.getSelectedBondIds()].sort((a, b) => a - b);
      if (atoms.length === 0 && bonds.length === 0) {
        const mask = this._lastSelectionSet.get(id);
        if (mask) atoms = mask.getIndices();
      }
      return this.createManualSelection(atoms, bonds);
    }
    return this.createManualSelection();
  }

  /**
   * Write the current live SelectionManager set into the active manual
   * SelectModifier so the list / selectionSet / highlight stay one truth.
   *
   * Rebuild only for committed edits or consumers bound to this region.
   */
  async writeLiveSelectionToActive({
    preserveLiveSelection = false,
  }: {
    preserveLiveSelection?: boolean;
  } = {}): Promise<void> {
    const run = this._writeLiveInFlight.then(async () => {
      // A full rebuild projects the active region back onto the canvas.
      // Store the remapped selection (even an empty one) before that happens.
      const built = this._world.sceneIndex.hasUnsavedChanges
        ? this.materializeSceneCommit(true)
        : undefined;
      const needsRebuild = built && this.installSceneFrameToHead(built.frame);
      const id = this.updateActiveManualSelection();
      if (needsRebuild || (id && this.consumersOfSelection(id).length > 0)) {
        await this.applyPipeline({
          changeKind: "full",
          preserveLiveSelection: preserveLiveSelection || !!needsRebuild,
        });
      }
    });
    this._writeLiveInFlight = run.catch(() => undefined);
    return run;
  }

  private updateActiveManualSelection(): string | undefined {
    const id = this.ensureEditableActiveSelection();
    const mod = this._modifierPipeline.modifiers().find((m) => m.id === id);
    if (!(mod instanceof SelectModifier) || !mod.isManual) {
      logger.warn(
        `writeLiveSelectionToActive: no writable SelectModifier for id=${id}`,
      );
      return;
    }

    const sm = this._world.selectionManager;
    const atoms = [...sm.getSelectedAtomIds()].sort((a, b) => a - b);
    const bonds = [...sm.getSelectedBondIds()].sort((a, b) => a - b);
    mod.setManualSelection(atoms, bonds);
    if (this._activeSelectionId !== id) {
      this._activeSelectionId = id;
    }

    // Immediate mask so Selections list / consumers see the set without
    // waiting on a full GPU rebuild.
    const nrows = this._system.frame?.has("atoms")
      ? this._system.frame.get("atoms").nRows
      : atoms.length > 0
        ? Math.max(...atoms) + 1
        : 0;
    this._lastSelectionSet.set(id, SelectionMask.fromIndices(nrows, atoms));
    // Always notify — same active id still means content changed.
    this.events.emit("active-selection-change", { id });
    return id;
  }

  /** Delete the live canvas selection as a single pending scene edit. */
  async deleteSelected(): Promise<void> {
    // A preceding pick may still be committing and remapping sparse ids.
    await this._writeLiveInFlight;
    const { selectionManager } = this._world;
    const selection = selectionManager.getState();
    if (!selection.atoms.size && !selection.bonds.size) return;
    const command = deleteSelectedCommand(
      this,
      selection,
      (frame, restoreEdits) =>
        this.installSceneFrame(frame, { pendingPick: true, restoreEdits }),
    );

    // Restore untinted buffers before the delete commands snapshot them.
    // A pipeline rebuild here would replace the edit pool with HEAD.
    selectionManager.clearSelection();
    const id = this._activeSelectionId;
    if (id) {
      const mod = this._modifierPipeline.modifiers().find((m) => m.id === id);
      if (mod instanceof SelectModifier && mod.isManual) {
        mod.setManualSelection([]);
        const mask = this._lastSelectionSet.get(id);
        if (mask) this._lastSelectionSet.set(id, SelectionMask.none(mask.size));
        this.events.emit("active-selection-change", { id });
      } else {
        // Canvas edits preserve expression and derived producers.
        this.createManualSelection();
      }
    }
    if (!command) return;
    await this.commandManager.execute(command);
  }

  /** Empty the active region's content; keep the list row + active id. */
  async clearActiveSelectionContent(): Promise<void> {
    const id = this._activeSelectionId;
    if (!id) {
      this._world.selectionManager.apply({ type: "clear" });
      return;
    }
    const mod = this._modifierPipeline.modifiers().find((m) => m.id === id);
    if (mod instanceof SelectModifier) {
      mod.setManualSelection([], []);
      await this.applyPipeline({ fullRebuild: true });
      return;
    }
    // Expression / other producers: blank the expression if present so the
    // mask becomes empty; otherwise just clear highlight.
    const anyMod = mod as { expression?: string };
    if (typeof anyMod.expression === "string") {
      anyMod.expression = "";
      await this.applyPipeline({ fullRebuild: true });
      return;
    }
    this._world.selectionManager.apply({ type: "clear" });
  }

  /**
   * Whether the active region currently has a non-empty selection
   * (highlight / mask). Used by the Esc ladder.
   */
  activeSelectionIsNonEmpty(): boolean {
    const sm = this._world.selectionManager;
    if (sm.getSelectedAtomIds().size > 0 || sm.getSelectedBondIds().size > 0) {
      return true;
    }
    const id = this._activeSelectionId;
    if (!id) return false;
    const mask = this._lastSelectionSet.get(id);
    if (mask && mask.count() > 0) return true;
    const mod = this._modifierPipeline.modifiers().find((m) => m.id === id);
    if (mod instanceof SelectModifier && mod.isManual) {
      const src = mod.selectionSource;
      if (Array.isArray(src) && src.length > 0) return true;
      if (mod.selectedBondIds.length > 0) return true;
    }
    return false;
  }

  /** Producers that reference `selectionId` as their selection scope. */
  consumersOfSelection(selectionId: string): Modifier[] {
    return this._modifierPipeline
      .modifiers()
      .filter((m) => m.selectionScopeId === selectionId);
  }

  /**
   * Remove the active producer. Blocked if consumers still reference it.
   * Returns whether it was removed.
   */
  removeActiveSelection(): boolean {
    const id = this._activeSelectionId;
    if (!id) return false;
    const consumers = this.consumersOfSelection(id);
    if (consumers.length > 0) {
      this.events.emit("status-message", {
        text: `Selection is used by ${consumers[0]?.name ?? "another modifier"}`,
        type: "warning",
      });
      return false;
    }
    const next = this.nextSelectionProducerId(id);
    this._modifierPipeline.removeEntry(id);
    if (this._activeSelectionId === id) {
      this.activateSelection(next);
    }
    void this.applyPipeline({ changeKind: "full" }).catch((error) => {
      logger.error("removeSelection applyPipeline failed", error);
    });
    return true;
  }

  /**
   * Remove the active producer when empty. Blocked if consumers still
   * reference it. Returns whether it was removed.
   */
  removeActiveSelectionIfEmpty(): boolean {
    if (!this._activeSelectionId) return false;
    if (this.activeSelectionIsNonEmpty()) return false;
    return this.removeActiveSelection();
  }

  /**
   * Shared Esc ladder steps 2–3 (after fence is handled by SelectMode):
   * non-empty → clear content; empty → pop region.
   */
  async escapeActiveSelection(): Promise<"cleared" | "removed" | "noop"> {
    if (!this._activeSelectionId) {
      const sm = this._world.selectionManager;
      if (
        sm.getSelectedAtomIds().size > 0 ||
        sm.getSelectedBondIds().size > 0
      ) {
        sm.apply({ type: "clear" });
        return "cleared";
      }
      return "noop";
    }
    if (this.activeSelectionIsNonEmpty()) {
      await this.clearActiveSelectionContent();
      return "cleared";
    }
    return this.removeActiveSelectionIfEmpty() ? "removed" : "noop";
  }

  /** Neighbor producer id after removing `exceptId`, or null. */
  private nextSelectionProducerId(exceptId: string): string | null {
    const producers = this.listSelectionProducers().filter(
      (m) => m.id !== exceptId,
    );
    return producers.length > 0
      ? (producers[producers.length - 1]?.id ?? null)
      : null;
  }

  /** Live selected bond count (SelectionManager). */
  public get pendingBondCount(): number {
    return this._world.selectionManager.getSelectedBondIds().size;
  }

  public setTheme(theme: Theme): void {
    this._styleManager.setTheme(theme);
    void this.applyPipeline({ changeKind: "full" }).catch((error) => {
      logger.error("setTheme applyPipeline failed", error);
    });
  }

  /**
   * @description Product categorical theme (`tab10` or `ovito`). Element CPK
   * stays on ModernTheme. Triggers a full pipeline rebuild so type colours
   * refresh (`changeKind: "full"`).
   */
  public setCategoricalTheme(
    id: import("./artist/style_manager").CategoricalThemeId,
  ): void {
    this._styleManager.setCategoricalTheme(id);
    this.events.emit("coloring-change", undefined);
    void this.applyPipeline({ changeKind: "full" }).catch((error) => {
      logger.error("setCategoricalTheme applyPipeline failed", error);
    });
  }

  public getCategoricalTheme(): import("./artist/style_manager").CategoricalThemeId {
    return this._styleManager.getCategoricalTheme();
  }

  /**
   * @description Element colour table (`ovito` default, `cpk`, `vivid`,
   * `vesta`). Repaints atoms placed in the edit pool at once and the
   * pipeline's layers on a full rebuild.
   */
  public async setElementPalette(
    id: import("./artist/style_manager").ElementPaletteId,
  ): Promise<void> {
    this._styleManager.setElementPalette(id);
    this.events.emit("coloring-change", undefined);
    this.artist.recolorFromTheme();
    await this.applyPipeline({ changeKind: "full" });
  }

  public getElementPalette(): import("./artist/style_manager").ElementPaletteId {
    return this._styleManager.getElementPalette();
  }

  /**
   * @description Override single element colours on top of the palette
   * (`{Zr: "#3b8fc4"}`; `null` drops one). Atoms and coordination polyhedra
   * repaint. Throws on an invalid patch before changing anything.
   * @param replace - Drop every override not in `patch` first.
   */
  public async setElementColors(
    patch: import("./artist/style_manager").ElementColorsPatch,
    replace = false,
  ): Promise<void> {
    this._styleManager.setElementColors(patch, replace);
    this.events.emit("coloring-change", undefined);
    this.artist.recolorFromTheme();
    await this.applyPipeline({ changeKind: "full" });
  }

  /** Copy of the per-element colour overrides. */
  public getElementColors(): import("./artist/style_manager").ElementColors {
    return this._styleManager.getElementColors();
  }

  /**
   * Canvas colour as `#RRGGBB`. Independent of the categorical theme.
   */
  public getBackgroundColor(): string {
    const c = this._world.scene.clearColor;
    const byte = (v: number) =>
      Math.round(Math.min(1, Math.max(0, v)) * 255)
        .toString(16)
        .padStart(2, "0");
    return `#${byte(c.r)}${byte(c.g)}${byte(c.b)}${c.a < 1 ? byte(c.a) : ""}`.toUpperCase();
  }

  public setBackgroundColor(color: string): void {
    if (
      typeof color !== "string" ||
      !/^#?[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(color)
    )
      throw new Error("Background must be a six- or eight-digit hex color");
    const hex = color.replace(/^#/, "");
    const r = Number.parseInt(hex.substring(0, 2), 16) / 255;
    const g = Number.parseInt(hex.substring(2, 4), 16) / 255;
    const b = Number.parseInt(hex.substring(4, 6), 16) / 255;
    const a =
      hex.length >= 8 ? Number.parseInt(hex.substring(6, 8), 16) / 255 : 1;
    this._world.scene.clearColor = new Color4(r, g, b, a);
    this.events.emit("background-change", this.getBackgroundColor());
    this._world.renderOnce();
  }

  public async setRepresentation(id: RepresentationId): Promise<void> {
    const representation = findRepresentation(id);
    await this.commandManager.execute(
      new SetVisualStyleCommand(this, { representation }),
    );
  }

  public async setMaterial(
    target: MaterialTarget,
    input: MaterialInput,
  ): Promise<MaterialStyle> {
    return await this.commandManager.execute(
      new SetMaterialCommand(this, target, input),
    );
  }

  public async applyVisualPreset(id: VisualPresetId): Promise<void> {
    const preset = findVisualPreset(id);
    await this.commandManager.execute(
      new SetVisualStyleCommand(this, {
        representation: preset.representation,
        materials: { atom: preset.atomMaterial, bond: preset.bondMaterial },
        bondColorMode: preset.bondColorMode,
        outline: preset.outline,
      }),
    );
  }

  /**
   * Update configuration at runtime.
   * Merges with existing config and propagates changes.
   */
  public setConfig(newConfig: Partial<MolvisConfig>): void {
    this._config = defaultMolvisConfig({ ...this._config, ...newConfig });

    if (newConfig.showUI !== undefined) {
      this._uiOverlay.style.display = this._config.showUI ? "block" : "none";
    }
  }

  /**
   * Queue a trajectory frame render using a "latest-wins" pattern.
   * Rapid calls (e.g. timeline scrubbing) coalesce: only the most recent
   * request executes after the current render finishes, skipping intermediates.
   */
  private queueTrajectoryFrameRender(forceFull = false): void {
    // A paused render loop (the page has not finished start(), or it was
    // stopped while the canvas was off-screen) used to drop this request.
    // The playhead still moved, so next/play looked loaded and did nothing.
    // Publish one draw while stopped; the running loop paints for itself.
    this._frameScheduler.request(forceFull);
    if (this._isRunning) return;
    void this._frameScheduler.idle().then(() => {
      this._world.renderOnce();
    });
  }

  /**
   * Render the currently active trajectory frame.
   *
   * Routes through the modifier pipeline so the per-frame work (selection,
   * color, slice, hide, draw…) all executes against the new frame.
   * `FrameDiff.classifyFrameTransition()` decides whether this is a
   * cheap position-only update or a full rebuild; the result is threaded
   * into `PipelineContext.changeKind` so the Draw modifiers can pick the
   * fast or slow path internally.
   */
  private async renderActiveTrajectoryFrame(forceFull = false): Promise<void> {
    this._currentFrame = this._system.trajectory.currentIndex;

    const hasGpuState =
      this._world.sceneIndex.meshRegistry.getAtomState() !== null;

    // Classify against the composed (and wrapped) frame, not `system.frame`.
    // Overlay topology lives on a second DataSource; the primary trajectory
    // does not carry those bonds, so classifying the primary would either
    // force a full rebuild every tick or miss a topology change.
    const composed = await this._modifierPipeline.composeHead(
      this._currentFrame,
    );
    const atomCount = composed.has("atoms") ? composed.get("atoms").nRows : 0;
    const bondCount = composed.has("bonds") ? composed.get("bonds").nRows : 0;

    let decision: FrameTransitionDecision;
    if (forceFull || !hasGpuState) {
      decision = {
        kind: "full",
        reasons: [forceFull ? "Forced full rebuild" : "No GPU state yet"],
        stats: { atomCount, bondCount },
      };
    } else {
      const trajectory = this._system.trajectory;
      const multiSource = this._modifierPipeline.enabledSourceCount() > 1;
      decision = classifyFrameTransition(this._lastRenderedFrame, composed, {
        previous:
          multiSource || this._lastRenderedIndex === null
            ? undefined
            : trajectory.sectionUpdates(this._lastRenderedIndex),
        next: multiSource
          ? undefined
          : trajectory.sectionUpdates(this._currentFrame),
      });
    }

    const perceiveBonds = this._modifierPipeline
      .modifiers()
      .some((m) => m.enabled && m instanceof ComputeBondsModifier);
    const changeKind = resolvePlaybackChangeKind(decision, perceiveBonds);
    const isPositionOnly = changeKind === "position";
    const selectionSnapshot = isPositionOnly
      ? null
      : captureStructuralSelectionSnapshot(this._world.selectionManager);

    await this.applyPipeline({ changeKind, composed });

    if (!isPositionOnly && selectionSnapshot) {
      reconcileSelectionAfterStructuralUpdate(
        this._world.selectionManager,
        decision.kind as Exclude<FrameUpdateKind, "position">,
        selectionSnapshot,
      );
    }
    this._lastRenderedFrame = composed;
    this._lastRenderedIndex = this._currentFrame;
  }

  /**
   * Re-render the active pipeline. The frame identifies the active source
   * state; visual style is always read from the app-wide StyleManager.
   */
  private renderFrameInternal(frame: Frame): Promise<void> {
    return this.applyPipeline({ changeKind: "full" }).then(() => {
      this._lastRenderedFrame = frame;
      this._lastRenderedIndex = null;
    });
  }

  public renderFrame(frame: Frame): void {
    void this.renderFrameInternal(frame).catch((error) => {
      logger.error("renderFrame failed", error);
    });
  }

  /**
   * Reset the app to its initial empty state.
   *
   * Clears every layer that holds frame-derived or user-authored
   * scene content, then restores boot state: empty pipeline + length-1
   * system trajectory (no Source until the user opens one).
   */
  public reset(): void {
    this._lastRenderedFrame = null;
    this._lastRenderedIndex = null;
    this._lastSelectionSet = new Map();

    this._world.selectionManager.clearSelection();
    this._world.highlighter.clearAll();
    this.overlayManager.clear();
    this.artist.clear();
    this.commandManager.clearHistory();
    this._modeManager?.switch_mode(ModeType.View);

    // Empty pipeline; prior DataSources disposed via pipeline.clear.
    this._sceneSession.bootstrapEmptyPrimary();
    this._currentFrame = this._system.trajectory.currentIndex;

    // Fire-and-forget: trigger computed so analysis panels clear themselves.
    void this.applyPipeline({ fullRebuild: true }).catch((error) => {
      logger.error("reset applyPipeline failed", error);
    });
  }

  /**
   * Run the modifier pipeline and let the pipeline's Draw modifiers
   * render the result.
   *
   * - `changeKind` is threaded into PipelineContext so Draw modifiers
   *   can pick the fast (position-only) or slow (full rebuild) path.
   * - For a full / topology rebuild we discard stale Highlighter
   *   originals so the pipeline-computed colors win.
   *
   * `fullRebuild: true` aliases to `changeKind: "full"`.
   *
   * The working frame is always built by the pipeline's composition head from
   * the DataSources currently in the pipeline at this `_currentFrame`.
   * Multi-DS contributions (e.g. a topology-only `bonds.dump` stacked on a
   * position-only `traj.lammpstrj`) merge into a single frame for downstream
   * modifiers; a single DS is a zero-config passthrough.
   */
  /**
   * Whether toggling `modifier.enabled` can be a visibility-only update
   * (no pipeline recompute). True for any Draws layer that does not
   * produce selection. False for pure data/selection modifiers (Slice,
   * Wrap PBC, Color by Property, Select, …).
   */
  /**
   * `changeKind` wins when set. Otherwise `fullRebuild: false` is a
   * position-only pass; omitted / true is a full rebuild.
   */
  public static resolvePipelineChangeKind(options?: {
    fullRebuild?: boolean;
    changeKind?: FrameChangeKind;
  }): FrameChangeKind {
    if (options?.changeKind) return options.changeKind;
    return options?.fullRebuild === false ? "position" : "full";
  }

  public static modifierToggleIsVisibilityOnly(modifier: {
    capabilities: ReadonlySet<ModifierCapability>;
  }): boolean {
    const caps = modifier.capabilities;
    if (!caps.has(ModifierCapability.Draws)) return false;
    if (caps.has(ModifierCapability.ProducesSelection)) return false;
    return true;
  }

  /**
   * Set a modifier's enabled flag. Visual layers only flip mesh
   * visibility (instant). Data/selection modifiers re-run the pipeline.
   */
  public async setEntryEnabled(
    entry: PipelineEntry,
    enabled: boolean,
  ): Promise<Frame | null> {
    if (entry.enabled === enabled) {
      return this.system.frame ?? null;
    }
    entry.enabled = enabled;

    // A session gate is the flag itself. It has no capabilities and no mesh.
    if (entry instanceof Session) {
      return this.system.frame ?? null;
    }

    // Disabling a source withholds its trajectory from composition, which
    // always needs a recompose — only a drawing modifier can be toggled by
    // flipping mesh visibility alone.
    const modifier = entry instanceof DataSource ? null : (entry as Modifier);
    if (modifier && MolvisApp.modifierToggleIsVisibilityOnly(modifier)) {
      // Same hook applyPipeline uses after compute — no recompose / GPU rebuild.
      modifier.applyVisibility(this, enabled);
      return this.system.frame ?? null;
    }

    return this.applyPipeline({ fullRebuild: true });
  }

  public async applyPipeline(options?: {
    /** Exact-ID writes keep their atom and bond sets through a rebuild. */
    preserveLiveSelection?: boolean;
    fullRebuild?: boolean;
    changeKind?: FrameChangeKind;
    composed?: Frame;
    restoreEdits?: () => void;
  }): Promise<Frame | null> {
    const changeKind: FrameChangeKind =
      MolvisApp.resolvePipelineChangeKind(options);

    if (changeKind === "full") {
      this._world.highlighter.discardSavedOriginals();
      // The pass owns the topology's lifetime, not the layers: Draw order is
      // the pipeline's (Bonds auto-attaches ahead of Particles), so a layer
      // that reset it would wipe whichever half registered first.
      this._world.sceneIndex.topology.clear();
    }

    const captured: { context: PipelineContext | null } = { context: null };
    const captureContext = ({ context }: { context: PipelineContext }) => {
      captured.context = context;
    };
    this._modifierPipeline.on(PipelineEvents.COMPUTED, captureContext);

    // Compose at the System playhead. `_currentFrame` is a cache of that
    // index for UI; if a seek updated the trajectory without going through
    // `MolvisApp.seekFrame`, using the cache would keep drawing frame 0
    // (topology + DCD augment looks loaded but next/play do nothing).
    const frameIndex = this._system.trajectory.currentIndex;
    this._currentFrame = frameIndex;
    // A modifier that throws fails the pass; the listener must not outlive it.
    let computed: Frame;
    try {
      computed = await this._modifierPipeline.compute(
        frameIndex,
        this,
        changeKind,
        options?.composed,
      );
    } finally {
      this._modifierPipeline.off(PipelineEvents.COMPUTED, captureContext);
    }

    // After all Draw modifiers have registered their layers, flush the
    // accumulated buffer state to the GPU and run the once-per-frame
    // side effects that used to live inside the (now-deleted) drawFrame
    // composer: slice mask upload, dirty bookkeeping, and the public
    // frame-rendered event.
    const renderTarget = computed;
    // Disabling Bonds hides the mesh but the scene still owns its edges.
    // Keep the layer in sync with the new rows for edits and re-enabling.
    if (changeKind === "full") {
      const layer = this._modifierPipeline
        .modifiers()
        .find((m): m is DrawBondModifier => m instanceof DrawBondModifier);
      if (layer && !layer.enabled && layer.matches(computed)) {
        await this.artist.drawBonds(computed, { radii: layer.radius });
      }
      options?.restoreEdits?.();
    }
    this.artist.applySceneIndexToMeshes();

    // Reflect each Draws-modifier's enable state on its render layer
    // — has to run *after* applySceneIndexToMeshes because it
    // unconditionally calls setEnabled(true) on layers whose state has
    // data, which would otherwise undo our hide.
    for (const m of this._modifierPipeline.modifiers()) {
      m.applyVisibility(this, m.enabled);
    }
    this.artist.applySliceMaskIfPresent(renderTarget);
    // Pipeline rebuild does not absorb the edit pool. Only clear dirty when
    // there is no edit overlay — otherwise hasUnsavedChanges would lie and
    // get_selected / confirm would treat canvas as clean HEAD.
    const meta = this._world.sceneIndex.metaRegistry;
    if (
      meta.atoms.edits.size === 0 &&
      meta.bonds.edits.size === 0 &&
      meta.atoms.deleted.size === 0 &&
      meta.bonds.deleted.size === 0
    ) {
      this._world.sceneIndex.markAllSaved();
    }
    this.events.emit("frame-rendered", {
      frame: renderTarget,
      box: renderTarget.box ?? undefined,
      changeKind,
    });

    // Fresh impostor colors are on the GPU. Re-project the active region
    // into SM (expression re-eval may have changed the mask), then rebuild
    // the highlight overlay from those clean buffers.
    if (changeKind === "full") {
      if (this._activeSelectionId && !options?.preserveLiveSelection) {
        this.syncHighlightFromActive(computed);
      }
      this._world.highlighter.invalidateAndRebuild();
    }

    const ctx = captured.context;

    // Execute post-render effects registered by modifiers during apply().
    if (ctx) {
      for (const effect of ctx.postRenderEffects) {
        effect();
      }
    }

    return computed;
  }

  /**
   * Replace the whole scene with a single source trajectory.
   *
   * Emits 'trajectory-change' through System.
   */
  public async replaceScene(
    trajectory: Trajectory,
    meta?: DataSourceOptions,
  ): Promise<void> {
    await this._sceneSession.replaceScene(trajectory, meta);
  }

  public async setTrajectory(
    trajectory: Trajectory,
    meta?: DataSourceOptions,
  ): Promise<void> {
    await this.replaceScene(trajectory, meta);
  }

  /**
   * Append one frame to the end of the live trajectory (vs.
   * {@link MolvisApp.setTrajectory}, which replaces it).
   *
   * The streaming ingress: a producer pushes frames as they are computed
   * without resending the run so far and without a pipeline rebuild per step.
   * See {@link SceneSession.appendFrame}.
   */
  public async appendFrame(
    frame: Frame,
    box?: Box,
    meta?: DataSourceOptions,
  ): Promise<{ index: number; installedScene: boolean }> {
    return this._sceneSession.appendFrame(frame, box, meta);
  }

  /**
   * Append an *additional* {@link DataSource} to the pipeline (vs.
   * {@link MolvisApp.setTrajectory}, which replaces the primary source).
   * See {@link SceneSession.addDataSource}.
   */
  public async addDataSource(ds: DataSource): Promise<void> {
    await this._sceneSession.addDataSource(ds);
  }

  /**
   * Remove a {@link DataSource} from the pipeline.
   * See {@link SceneSession.removeDataSource}.
   */
  public async removeDataSource(id: string): Promise<void> {
    await this._sceneSession.removeDataSource(id);
  }

  /**
   * Navigate to the next frame. Async to support streaming trajectories;
   * fire-and-forget callers don't need to await — `frame-change` events
   * still drive the rest of the system.
   */
  public async nextFrame(): Promise<void> {
    if (await this._system.nextFrame()) {
      this._currentFrame = this._system.trajectory.currentIndex;
      this.queueTrajectoryFrameRender();
    }
  }

  /**
   * Navigate to the previous frame.
   */
  public async prevFrame(): Promise<void> {
    if (await this._system.prevFrame()) {
      this._currentFrame = this._system.trajectory.currentIndex;
      this.queueTrajectoryFrameRender();
    }
  }

  /**
   * Seek to a specific frame index. Capture can also wait for the queued
   * pipeline pass, including a still-pending draw of the current index.
   */
  public async seekFrame(
    index: number,
    { waitForRender = false } = {},
  ): Promise<void> {
    if (await this._system.seekFrame(index)) {
      this._currentFrame = this._system.trajectory.currentIndex;
      this.queueTrajectoryFrameRender();
    }
    if (waitForRender) await this._frameScheduler.idle(true);
  }
}

/** Merge explicit and mask-derived bond rows, deduplicated and ascending. */
function mergeBonds(...groups: readonly (readonly number[])[]): number[] {
  const seen = new Set<number>();
  for (const group of groups) {
    for (const bond of group) seen.add(bond);
  }
  return [...seen].sort((a, b) => a - b);
}
