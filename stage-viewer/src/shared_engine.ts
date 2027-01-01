import {
  type Camera,
  Engine,
  type EngineView,
  type Observer,
  type PointerInfo,
} from "@babylonjs/core";
import type { Molvis } from "@molcrafts/molvis-stage";

interface SharedView {
  readonly app: Molvis;
  readonly view: EngineView;
  readonly onViewChange: Observer<Camera> | null;
  readonly onPointer: Observer<PointerInfo> | null;
  readonly unsubscribe: readonly (() => void)[];
  readonly onFocus: () => void;
  visible: boolean;
  /** Frames still to draw; a view with none left keeps its last image. */
  pending: number;
}

/**
 * Frames to draw after a change. Babylon's view step resizes the shared
 * drawing buffer to the view before it draws, so a second frame settles any
 * first-frame size change.
 */
const SETTLE_FRAMES = 2;

/**
 * One BabylonJS engine behind every `<molvis-viewer engine="shared">` on a
 * page.
 *
 * Each viewer keeps its own scene and camera and draws through an engine view
 * onto its own 2D canvas; one hidden WebGL canvas owns the only context. A
 * view draws on screen after a scene change, resize, pointer input or camera
 * motion. A camera turns only when its scene renders, so pointer input wakes
 * the view and camera motion (inertia included) keeps it drawing. Pointer
 * input follows the viewer under the pointer: only that scene and camera
 * listen, so dragging one structure never turns another.
 */
export class SharedViewerEngine {
  private static current: SharedViewerEngine | null = null;

  /** The page's shared engine, created on first use. */
  static acquire(): SharedViewerEngine {
    if (SharedViewerEngine.current) return SharedViewerEngine.current;
    const masterCanvas = document.createElement("canvas");
    masterCanvas.dataset.molvisSharedEngineCanvas = "";
    masterCanvas.width = 1;
    masterCanvas.height = 1;
    masterCanvas.setAttribute("aria-hidden", "true");
    masterCanvas.style.cssText =
      "position:fixed;left:-2px;top:-2px;width:1px;height:1px;opacity:0;pointer-events:none;";
    document.body.appendChild(masterCanvas);
    const engine = new Engine(
      masterCanvas,
      true,
      { alpha: false, preserveDrawingBuffer: false, stencil: true },
      true,
    );
    SharedViewerEngine.current = new SharedViewerEngine(engine);
    return SharedViewerEngine.current;
  }

  private readonly views = new Map<HTMLCanvasElement, SharedView>();
  private focused: HTMLCanvasElement | null = null;

  private readonly render = (): void => {
    const target = this.engine.activeView?.target;
    if (!target) return;
    const entry = this.views.get(target);
    if (!entry) return;
    entry.app.world.renderOnce();
    entry.pending = Math.max(0, entry.pending - 1);
    if (entry.pending === 0) entry.view.enabled = false;
  };

  constructor(readonly engine: Engine) {
    this.engine.runRenderLoop(this.render);
  }

  /** Draw `app` onto `canvas` through this engine. */
  add(canvas: HTMLCanvasElement, app: Molvis): void {
    if (this.views.has(canvas)) {
      throw new Error("This canvas already has a shared-engine view.");
    }
    const view = this.engine.registerView(canvas, app.world.camera, true);
    const invalidate = () => this.invalidate(canvas);
    const onFocus = () => this.focus(canvas);
    canvas.addEventListener("pointerenter", onFocus);
    canvas.addEventListener("pointerdown", onFocus);
    const entry: SharedView = {
      app,
      view,
      onViewChange:
        app.world.camera.onViewMatrixChangedObservable.add(invalidate),
      onPointer: app.world.scene.onPointerObservable.add(invalidate),
      unsubscribe: [
        app.events.on("background-change", invalidate),
        app.events.on("representation-change", invalidate),
        app.events.on("frame-rendered", invalidate),
      ],
      onFocus,
      visible: false,
      pending: SETTLE_FRAMES,
    };
    view.enabled = false;
    this.views.set(canvas, entry);
    // Only the viewer under the pointer listens; the rest wait for focus.
    app.world.camera.detachControl();
    app.world.scene.detachControl();
  }

  /** Draw the view again on the next frames, if it is on screen. */
  invalidate(canvas: HTMLCanvasElement): void {
    const entry = this.views.get(canvas);
    if (!entry) return;
    entry.pending = SETTLE_FRAMES;
    entry.view.enabled = entry.visible;
  }

  /** Mark the view on or off screen; an off-screen view is never drawn. */
  setVisible(canvas: HTMLCanvasElement, visible: boolean): void {
    const entry = this.views.get(canvas);
    if (!entry) return;
    entry.visible = visible;
    entry.view.enabled = visible && entry.pending > 0;
  }

  /** Stop drawing `canvas`; the engine goes once its last view does. */
  remove(canvas: HTMLCanvasElement): void {
    const entry = this.views.get(canvas);
    if (!entry) return;
    canvas.removeEventListener("pointerenter", entry.onFocus);
    canvas.removeEventListener("pointerdown", entry.onFocus);
    entry.onViewChange?.remove();
    entry.onPointer?.remove();
    for (const unsubscribe of entry.unsubscribe) unsubscribe();
    entry.view.enabled = false;
    this.engine.unRegisterView(canvas);
    this.views.delete(canvas);
    if (this.focused === canvas) {
      this.focused = null;
      this.engine.inputElement = null;
    }
    if (this.views.size === 0) this.dispose();
  }

  private focus(canvas: HTMLCanvasElement): void {
    if (this.focused === canvas) return;
    const previous = this.focused ? this.views.get(this.focused) : undefined;
    previous?.app.world.camera.detachControl();
    previous?.app.world.scene.detachControl();
    const entry = this.views.get(canvas);
    if (!entry) return;
    this.focused = canvas;
    this.engine.inputElement = canvas;
    entry.app.world.scene.attachControl();
    entry.app.world.camera.attachControl(true);
  }

  private dispose(): void {
    this.engine.stopRenderLoop(this.render);
    const masterCanvas = this.engine.getRenderingCanvas();
    this.engine.dispose();
    masterCanvas?.remove();
    if (SharedViewerEngine.current === this) SharedViewerEngine.current = null;
  }
}
