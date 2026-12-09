import {
  type Camera,
  Constants,
  type Observer,
  PostProcess,
  type RenderTargetTexture,
} from "@babylonjs/core";
import { OCCLUSION_COMPOSITE_SHADER } from "../shaders/occlusion";
import {
  type OcclusionRenderer,
  type OcclusionTerms,
  occlusionTarget,
} from "./occlusion";

/**
 * Progressive ambient occlusion and soft shadows on the viewport. Every
 * frame draws one occlusion sample, with its own kernel rotation and light
 * jitter, and folds it into a per-pixel running mean; the mean restarts when
 * the camera moves and, pixel by pixel, where the depth changed under a still
 * camera. A post-process, first on the camera, darkens the frame by the mean.
 */
export class OcclusionPass {
  private sampleTarget: RenderTargetTexture | null = null;
  private history: [RenderTargetTexture, RenderTargetTexture] | null = null;
  private current = 0;
  private frame = 0;
  private readonly lastView = new Float32Array(16);
  private readonly lastProjection = new Float32Array(16);
  private readonly composite: PostProcess;
  private readonly observer: Observer<Camera>;
  private disposed = false;

  constructor(
    private readonly camera: Camera,
    private readonly occlusion: OcclusionRenderer,
    private terms: OcclusionTerms,
  ) {
    const scene = camera.getScene();
    this.composite = new PostProcess(
      "molvis_occlusion",
      OCCLUSION_COMPOSITE_SHADER,
      [],
      ["occlusionSampler"],
      1.0,
      null,
      Constants.TEXTURE_NEAREST_SAMPLINGMODE,
      scene.getEngine(),
    );
    this.composite.onApplyObservable.add((effect) => {
      const history = this.history?.[this.current];
      if (history) effect.setTexture("occlusionSampler", history);
    });
    // First, so anti-aliasing and depth of field see the occluded frame —
    // once compiled: a post-process that is not ready blanks the frame.
    this.composite.getEffect().executeWhenCompiled(() => {
      if (!this.disposed) camera.attachPostProcess(this.composite, 0);
    });
    this.observer = scene.onBeforeCameraRenderObservable.add((active) => {
      if (active === this.camera) this.refine();
    });
  }

  /** Change which terms are computed; the accumulated mean restarts. */
  setTerms(terms: OcclusionTerms): void {
    this.terms = terms;
    this.frame = 0;
  }

  dispose(): void {
    this.disposed = true;
    this.camera.getScene().onBeforeCameraRenderObservable.remove(this.observer);
    this.camera.detachPostProcess(this.composite);
    this.composite.dispose();
    this.sampleTarget?.dispose();
    for (const texture of this.history ?? []) texture.dispose();
  }

  private refine(): void {
    if (!this.occlusion.isReady()) return;
    const engine = this.camera.getScene().getEngine();
    const width = engine.getRenderWidth();
    const height = engine.getRenderHeight();
    const resized = this.ensureTargets(width, height);
    const reset = resized || this.cameraMoved() || this.frame === 0;
    if (reset) this.frame = 0;
    const [sample, history] = [this.sampleTarget, this.history];
    if (!sample || !history) return;
    this.occlusion.sample(sample, this.frame, this.terms);
    const next = 1 - this.current;
    this.occlusion.accumulate(
      history[next],
      sample,
      history[this.current],
      reset,
    );
    this.current = next;
    this.frame += 1;
  }

  /** Whether the camera's view or projection changed since the last frame. */
  private cameraMoved(): boolean {
    const view = this.camera.getViewMatrix().m;
    const projection = this.camera.getProjectionMatrix().m;
    let moved = false;
    for (let i = 0; i < 16; i++) {
      if (
        view[i] !== this.lastView[i] ||
        projection[i] !== this.lastProjection[i]
      ) {
        moved = true;
      }
    }
    this.lastView.set(view);
    this.lastProjection.set(projection);
    return moved;
  }

  /** (Re)create the targets at the render size; true when they changed. */
  private ensureTargets(width: number, height: number): boolean {
    const sample = this.sampleTarget;
    if (
      sample &&
      sample.getRenderWidth() === width &&
      sample.getRenderHeight() === height
    ) {
      return false;
    }
    sample?.dispose();
    for (const texture of this.history ?? []) texture.dispose();
    const scene = this.camera.getScene();
    this.sampleTarget = occlusionTarget(
      scene,
      "molvis_occlusion_sample",
      width,
      height,
    );
    this.history = [
      occlusionTarget(scene, "molvis_occlusion_mean0", width, height),
      occlusionTarget(scene, "molvis_occlusion_mean1", width, height),
    ];
    this.current = 0;
    return true;
  }
}
