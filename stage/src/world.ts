import {
  ArcRotateCamera,
  Color3,
  DefaultRenderingPipeline,
  DepthOfFieldEffectBlurLevel,
  DirectionalLight,
  type Engine,
  FxaaPostProcess,
  HemisphericLight,
  Scene,
  Tools,
  Vector3,
} from "@babylonjs/core";
import { frameHasStructure } from "./analysis/requirements";
import type { MolvisApp } from "./app";
import { CameraAnimator } from "./camera/animator";
import {
  AXIS_VIEWS,
  anglesFromForward,
  FIT_BOX_PADDING,
  FIT_PADDING,
  type FitView,
  fitBoxToView,
  ISO_ALPHA,
  ISO_BETA,
} from "./camera/fit";
import { computeObb } from "./camera/obb";
import { AxisHelper } from "./gizmo/axis_helper";
import { GridGround } from "./grid";
import { shouldDrawBox } from "./io/box_presence";
import type { ModeManager } from "./mode";
import { Picker } from "./picker";
import { OcclusionRenderer } from "./render/occlusion";
import { OcclusionPass } from "./render/occlusion_pass";
import { SceneIndex } from "./scene_index";
import { TargetIndicator } from "./target_indicator";
import { logger } from "./utils/logger";
import { ViewportSettings } from "./viewport_settings";

/** Copy a WASM Float64 array out to owned memory and free the handle. */
function copyAndFreeF64(wa: {
  toCopy(): Float64Array;
  free(): void;
}): Float64Array {
  try {
    return wa.toCopy();
  } finally {
    wa.free();
  }
}

export class World {
  private _engine: Engine;
  private _app: MolvisApp;
  private _scene: Scene;
  private _camera: ArcRotateCamera;
  private _canvas: HTMLCanvasElement | null = null;
  private _fxaa?: FxaaPostProcess;
  /** Ambient occlusion and shadows of the impostors (shared with captures). */
  private _occlusion?: OcclusionRenderer;
  /** Their progressive accumulation on the viewport (Settings → Effects). */
  private _occlusionPass?: OcclusionPass;
  /** Depth-of-field pipeline (Settings → Graphics). Off by default. */
  private _dof?: DefaultRenderingPipeline;
  private _modeManager?: ModeManager;
  private _lastRadius = 10;
  private readonly _renderLoop = () => {
    this.renderOnce();
    const fps = this._engine.getFps();
    this._app.events.emit("fps-change", fps);
  };
  /**
   * Leaving the canvas mid-drag often drops the matching pointerup (capture
   * failure / pointerId mismatch). Treat leave as release so the orbit/pan
   * gesture cannot stick until the next canvas click.
   */
  private readonly _onCanvasPointerLeave = (evt: PointerEvent): void => {
    this.releaseCameraPointerDrag(evt);
  };

  // Viewport/Camera settings
  public viewportSettings: ViewportSettings;
  public targetIndicator: TargetIndicator;
  public axisHelper?: AxisHelper;
  public grid: GridGround;
  public cameraAnimator: CameraAnimator;

  // New unified selection system
  public sceneIndex: SceneIndex;
  public picker: Picker;

  private renderOrientation = false;
  private releaseOrientation: () => void;

  constructor(canvas: HTMLCanvasElement, engine: Engine, app: MolvisApp) {
    this._engine = engine;
    this._app = app;
    this.releaseOrientation = app.events.on("frame-rendered", ({ frame }) => {
      this.renderOrientation = frameHasStructure(frame);
    });

    const scene = new Scene(engine);
    // Hover/pick uses the custom Picker pipeline, so disable Babylon's
    // built-in pointer-move picking to avoid duplicate per-move ray tests.
    scene.skipPointerMovePicking = true;
    scene.autoClear = true;
    scene.autoClearDepthAndStencil = true;

    if (this._app.config.useRightHandedSystem) {
      scene.useRightHandedSystem = true;
    }

    const camera = new ArcRotateCamera(
      "camera",
      Math.PI / 4, // alpha – 45° in XY plane
      Math.acos(1 / Math.sqrt(3)), // beta – view from (a,a,a) direction
      10, // radius
      Vector3.Zero(),
      scene,
    );
    // Use Z as global up axis in a right-handed coordinate system.
    camera.upVector = new Vector3(0, 0, 1);
    this._canvas = canvas;
    if (this._app.config.interactive !== false) {
      camera.attachControl(canvas, true);
      // pointerleave: end camera drag even if the browser never delivers
      // pointerup to the canvas (common when the cursor exits into sidebars).
      canvas.addEventListener("pointerleave", this._onCanvasPointerLeave);
    }

    this._lastRadius = camera.radius;

    // Sync orthographic zoom bounds + DoF focus with radius changes.
    scene.onBeforeRenderObservable.add(() => {
      if (
        this._lastRadius > 0 &&
        Math.abs(camera.radius - this._lastRadius) > 0.0001
      ) {
        if (camera.mode === 1) {
          const scale = camera.radius / this._lastRadius;
          if (
            camera.orthoTop !== null &&
            camera.orthoBottom !== null &&
            camera.orthoLeft !== null &&
            camera.orthoRight !== null
          ) {
            camera.orthoTop *= scale;
            camera.orthoBottom *= scale;
            camera.orthoLeft *= scale;
            camera.orthoRight *= scale;
          }
        }
        if (this._dof?.depthOfField) {
          this._dof.depthOfField.focusDistance = Math.max(
            1,
            camera.radius * 1000,
          );
        }
      }
      this._lastRadius = camera.radius;
    });

    scene.activeCamera = camera;

    this.viewportSettings = new ViewportSettings(scene, camera);
    this.targetIndicator = new TargetIndicator(scene);
    if (this._app.config.decorations !== false) {
      this.axisHelper = new AxisHelper(this._engine, camera);
    }
    this.grid = new GridGround(scene, camera, this._engine);
    const hemiLight = new HemisphericLight(
      "hemiLight",
      new Vector3(0, 0, 1),
      scene,
    );
    hemiLight.intensity = 0.84;
    hemiLight.groundColor = new Color3(0.72, 0.72, 0.72);
    hemiLight.specular = Color3.Black();
    const dirLight = new DirectionalLight(
      "dirLight",
      new Vector3(0, 0, 1),
      scene,
    );
    dirLight.parent = camera;
    dirLight.intensity = 0.48;
    dirLight.specular = new Color3(0.6, 0.6, 0.6);
    this.sceneIndex = new SceneIndex();
    this.picker = new Picker(() => app.objects.objects, scene);

    this._scene = scene;
    this._camera = camera;

    // Programmable camera trajectories (turntable preview + deterministic
    // export) render through a dedicated camera so the user's interactive
    // view is never mutated. See stage/src/camera/.
    this.cameraAnimator = new CameraAnimator({
      scene,
      mainCamera: camera,
      viewport: this.viewportSettings.getConfig(),
      renderOnce: () => this.renderOnce(),
      getBounds: () => this.sceneIndex.getBounds(),
      getAspectRatio: (cam) => this._engine.getAspectRatio(cam),
    });
  }

  public get scene(): Scene {
    return this._scene;
  }

  public get camera(): ArcRotateCamera {
    return this._camera;
  }

  public get mode() {
    return this._modeManager?.currentMode;
  }

  public setMode(modeManager: ModeManager) {
    this._modeManager = modeManager;
  }

  // Camera control methods
  public focusOn(target: Vector3) {
    this.camera.setTarget(target);
  }

  /**
   * Park the camera at the default empty-scene home pose (iso angles, radius
   * 10, origin target). Does not inspect scene geometry.
   *
   * Python / RPC: `camera.reset`. Framing content is {@link fit}.
   */
  public reset(): void {
    this.camera.setTarget(Vector3.Zero());
    this.camera.radius = 10;
    this.camera.alpha = ISO_ALPHA;
    this.camera.beta = ISO_BETA;
  }

  /**
   * Frame the scene.
   *
   * Builds a radius-aware oriented bounding box, then fits it per-axis to
   * the viewport. A real simulation cell (not a 1×1×1 placeholder) is the
   * default framing target so Reset camera fills the view with the box.
   * `viewDirection: "auto"` looks down the structure's minor axis for the
   * largest silhouette; the default `"iso"` keeps the stable α=45°/β=60° view;
   * `"current"` keeps the camera's orientation and only reframes; an axis
   * name (`"-y"`, …, see {@link AXIS_VIEWS}) looks head-on along that axis.
   *
   * When there is no framable geometry (no atoms / box corners), falls back
   * to {@link reset}. Does not draw or clear scene content.
   *
   * Python / RPC: `camera.fit`.
   */
  public fit(options?: { viewDirection?: FitView; frameBox?: boolean }): void {
    const view = options?.viewDirection ?? "iso";
    const viewDirection =
      view === "current"
        ? { alpha: this.camera.alpha, beta: this.camera.beta }
        : view in AXIS_VIEWS
          ? anglesFromForward(AXIS_VIEWS[view])
          : (view as "iso" | "auto");
    const useBox = options?.frameBox ?? shouldDrawBox(this._app.frame?.box);
    const merged = this.collectFramingPoints(useBox);

    if (!merged) {
      this.reset();
      return;
    }

    const obb = computeObb(merged.points, merged.radii);
    const result = fitBoxToView(
      obb,
      this.camera.fov,
      this._engine.getAspectRatio(this.camera),
      {
        viewDirection,
        padding: useBox ? FIT_BOX_PADDING : FIT_PADDING,
      },
    );

    this.camera.setTarget(result.center);
    this.camera.radius = result.radius;
    this.camera.alpha = result.direction.alpha;
    this.camera.beta = result.direction.beta;

    // Grow the clip planes so the framed scene is never culled. The default
    // `farClipPlane` (1000 Å, tuned for ordinary molecules) is smaller than
    // the camera distance needed to frame large structures (e.g. a packing
    // box spanning ~2000 Å sits entirely beyond a 1000 Å far plane → blank
    // viewport). The fit scales the camera *distance* with the scene but not
    // the frustum, so do it here. Only ever push the far plane out — never
    // shrink below the user's configured value — and lift the near plane
    // proportionally to preserve depth-buffer precision.
    const maxExtent =
      2 * Math.max(obb.halfExtents[0], obb.halfExtents[1], obb.halfExtents[2]);
    const needFar = (result.radius + maxExtent) * 2;
    if (needFar > this.camera.maxZ) {
      this.camera.maxZ = needFar;
      this.camera.minZ = Math.max(this.camera.minZ, needFar / 50000);
    }
  }

  /**
   * Gather the point cloud used to frame the scene. A real simulation cell
   * contributes only its eight corners (radius 0) so the box fills the
   * view. Otherwise the radius-aware atom data, and failing that the corners
   * of any imported surface geometry — a scene holding only a mesh is still
   * something to look at. Returns `null` when there is nothing to frame.
   */
  private collectFramingPoints(
    frameBox: boolean,
  ): { points: Float64Array; radii: Float64Array } | null {
    const box = this._app.frame?.box;
    if (frameBox && shouldDrawBox(box)) {
      const corners = copyAndFreeF64(box.corners());
      if (corners.length >= 24) {
        return {
          points: new Float64Array(corners.subarray(0, 24)),
          radii: new Float64Array(8),
        };
      }
    }
    const atoms = this.sceneIndex.getBoundsData();
    if (atoms) return atoms;

    const surfaces = this._app.artist.surfaceFramingPoints();
    if (!surfaces) return null;
    return { points: surfaces, radii: new Float64Array(surfaces.length / 3) };
  }

  public takeScreenShot() {
    logger.info("[World] Taking screenshot...");
    Tools.CreateScreenshotUsingRenderTarget(
      this._engine,
      this.camera,
      { precision: 1 },
      (data) => {
        const link = document.createElement("a");
        link.download = `molvis-screenshot-${Date.now()}.png`;
        link.href = data;
        link.click();
        logger.info("[World] Screenshot downloaded");
      },
    );
  }

  /**
   * Start the render loop
   */
  public start() {
    this._engine.runRenderLoop(this._renderLoop);
  }

  /**
   * Stop the render loop
   */
  public stop() {
    this._engine.stopRenderLoop(this._renderLoop);
  }

  /**
   * Resize the engine and immediately re-render so the canvas is never
   * displayed in a cleared (blank) state between resize and the next
   * render-loop tick.
   */
  public resize() {
    this._engine.resize();
    this.renderOnce();
  }

  public renderOnce() {
    this.scene.render();
    if (this.renderOrientation) this.axisHelper?.render();
    this._app.overlayManager.updateScreenPositions();
  }

  /**
   * End an in-progress camera pointer drag as if the button was released.
   *
   * Called when the pointer leaves the canvas while a button is still down.
   * Clears browser capture and Babylon's stuck pointer-input state
   * (`ArcRotateCameraPointersInput._pointA`). No-ops when a mode has
   * intentionally detached camera controls (fence select, atom drag, …).
   */
  public releaseCameraPointerDrag(evt?: PointerEvent): void {
    const canvas = this._canvas;
    if (!canvas) return;
    // Only mouse/pen orbit-pan; multi-touch can leave the surface briefly.
    if (evt?.pointerType === "touch") return;
    // Camera detached ⇒ some other gesture owns the pointer; leave it alone.
    if (!this._camera.inputs.attachedToElement) return;
    // Leave with no button held is a normal hover exit.
    if (evt && evt.buttons === 0) return;

    if (evt) {
      try {
        if (canvas.hasPointerCapture?.(evt.pointerId)) {
          canvas.releasePointerCapture(evt.pointerId);
        }
      } catch {
        // Synthetic / already-released pointers are fine to ignore.
      }

      // Zero DeviceInput mouse buttons so the next gesture starts clean.
      canvas.dispatchEvent(
        new PointerEvent("pointercancel", {
          bubbles: true,
          cancelable: true,
          pointerId: evt.pointerId,
          pointerType: evt.pointerType || "mouse",
          isPrimary: evt.isPrimary,
          clientX: evt.clientX,
          clientY: evt.clientY,
          screenX: evt.screenX,
          screenY: evt.screenY,
          button: 0,
          buttons: 0,
          ctrlKey: evt.ctrlKey,
          shiftKey: evt.shiftKey,
          altKey: evt.altKey,
          metaKey: evt.metaKey,
        }),
      );
    }

    // POINTERUP can be skipped on pointerId mismatch; rebuild camera inputs
    // so active point trackers cannot keep orbiting after leave.
    const noPreventDefault = this._camera.inputs.noPreventDefault;
    this._camera.detachControl();
    this._camera.attachControl(noPreventDefault);
  }

  /** Dispose only this world's resources, leaving a shared engine intact. */
  public dispose(): void {
    this.stop();
    if (this._canvas) {
      this._canvas.removeEventListener(
        "pointerleave",
        this._onCanvasPointerLeave,
      );
      this._canvas = null;
    }
    this.camera.detachControl();
    this.releaseOrientation();
    this.axisHelper?.dispose();
    this._occlusionPass?.dispose();
    this._occlusion?.dispose();
    this._scene.dispose();
  }

  /**
   * Apply graphics settings
   */
  public applyGraphicsSettings(config: import("./settings").GraphicsConfig) {
    if (!config) return;

    // 1. Hardware Scaling (Resolution)
    // `hardwareScaling` is a quality multiplier relative to the display's native DPR.
    // 1.0 = native DPR, 0.5 = lower quality / faster, 2.0 = supersample / sharper.
    if (config.hardwareScaling !== undefined) {
      const quality = Number.isFinite(config.hardwareScaling)
        ? Math.max(config.hardwareScaling, 0.1)
        : 1.0;
      const devicePixelRatio = window.devicePixelRatio || 1;
      this._engine.setHardwareScalingLevel(1.0 / (quality * devicePixelRatio));
    }

    // 2. FXAA
    if (config.fxaa) {
      if (!this._fxaa) {
        this._fxaa = new FxaaPostProcess("fxaa", 1.0, this.camera);
      }
    } else {
      if (this._fxaa) {
        this._fxaa.dispose();
        this._fxaa = undefined;
      }
    }
  }

  /**
   * The occlusion renderer over this world's objects, created on first use.
   * Captures draw their own samples with it.
   */
  public occlusionRenderer(): OcclusionRenderer {
    this._occlusion ??= new OcclusionRenderer(
      this._scene,
      () => this._app.objects.objects,
      this._app,
    );
    return this._occlusion;
  }

  public applyEffectsSettings(
    config: Pick<
      import("./settings").EffectsSettings,
      "ssao" | "shadows" | "dof"
    >,
  ) {
    // 3. Ambient occlusion and soft shadows, refined over still frames.
    const terms = { ao: config.ssao, shadows: config.shadows };
    if (terms.ao || terms.shadows) {
      if (this._occlusionPass) this._occlusionPass.setTerms(terms);
      else
        this._occlusionPass = new OcclusionPass(
          this._camera,
          this.occlusionRenderer(),
          terms,
        );
    } else if (this._occlusionPass) {
      this._occlusionPass.dispose();
      this._occlusionPass = undefined;
    }

    // 4. Depth of field — focus plane tracks camera radius (orbit target).
    if (config.dof) {
      if (!this._dof) {
        try {
          const pipe = new DefaultRenderingPipeline(
            "molvis_dof",
            true,
            this._scene,
            [this._camera],
          );
          // Only DoF — FXAA/SSAO stay as independent pipelines.
          pipe.fxaaEnabled = false;
          pipe.bloomEnabled = false;
          pipe.sharpenEnabled = false;
          pipe.imageProcessingEnabled = false;
          pipe.depthOfFieldEnabled = true;
          pipe.depthOfFieldBlurLevel = DepthOfFieldEffectBlurLevel.Low;
          pipe.depthOfField.fStop = 1.4;
          pipe.depthOfField.focalLength = 50;
          this._dof = pipe;
        } catch (err) {
          throw new Error("Depth of field is unavailable", { cause: err });
        }
      }
      if (this._dof?.depthOfField) {
        // Babylon focusDistance is in scene-units/1000 (mm-like).
        this._dof.depthOfField.focusDistance = Math.max(
          1,
          this._camera.radius * 1000,
        );
      }
    } else if (this._dof) {
      this._dof.dispose();
      this._dof = undefined;
    }
  }
}
