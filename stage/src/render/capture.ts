import {
  Camera,
  Constants,
  type Engine,
  Matrix,
  RenderTargetTexture,
  type Scene,
} from "@babylonjs/core";
import { ImpostorChunks } from "../artist/impostor_chunks";
import type { MolecularObject } from "../scene/molecular_object";
import { PickLayers } from "../scene/pick_layers";
import {
  guarded,
  jitterOffsets,
  planTiles,
  projectionForAspect,
  type Tile,
  tileProjection,
  writeTile,
} from "./capture_plan";
import {
  type OcclusionRenderer,
  type OcclusionTerms,
  occlusionTarget,
} from "./occlusion";

/** Jittered renders per pixel when a capture does not say: anti-aliasing. */
export const DEFAULT_CAPTURE_SAMPLES = 4;
/** The same with occlusion baked in, which needs more samples to converge. */
export const OCCLUDED_CAPTURE_SAMPLES = 16;
/**
 * Pixels rendered beyond each side of a tile when occlusion is baked in, so
 * rays near the tile's edge find the occluders past it.
 */
export const OCCLUSION_GUARD_BAND = 256;

/** Largest tile side a capture renders: well inside every GPU's limits. */
export const MAX_CAPTURE_TILE = 4096;

/** What a capture draws from. */
export interface CaptureSource {
  readonly scene: Scene;
  readonly camera: Camera;
  readonly objects: () => readonly MolecularObject[];
  /** Occlusion to bake in, when the viewport shows it. */
  readonly occlusion: {
    readonly renderer: OcclusionRenderer;
    readonly terms: OcclusionTerms;
  } | null;
}

export interface CaptureOptions {
  readonly width: number;
  readonly height: number;
  /**
   * Jittered renders averaged per pixel: anti-aliasing and converged
   * occlusion. Default {@link DEFAULT_CAPTURE_SAMPLES}, or
   * {@link OCCLUDED_CAPTURE_SAMPLES} with occlusion.
   */
  readonly samples?: number;
  /** Clear to a transparent background. */
  readonly transparent: boolean;
}

/** RGBA pixels, top row first. */
export interface CapturedImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

/**
 * Render the current view at any size: in tiles no larger than
 * {@link MAX_CAPTURE_TILE} (an 8K image is four), each the mean of `samples`
 * renders jittered inside the pixel, with the occlusion baked in — every
 * sample rotates its AO kernel and light, so the mean is smooth. Distant
 * chunks draw at full detail, since the capture is sharper than the canvas.
 */
export async function captureImage(
  source: CaptureSource,
  options: CaptureOptions,
): Promise<CapturedImage> {
  const { scene, camera, occlusion } = source;
  const { width, height } = options;
  const samples =
    options.samples ??
    (occlusion ? OCCLUDED_CAPTURE_SAMPLES : DEFAULT_CAPTURE_SAMPLES);
  if (!Number.isInteger(samples) || samples < 1) {
    throw new Error("capture samples must be a positive integer");
  }
  const engine = scene.getEngine();
  const full = projectionForAspect(
    camera.getProjectionMatrix(true).m,
    engine.getRenderWidth() / engine.getRenderHeight(),
    width / height,
    fixedFov(camera),
  );
  const margin = occlusion ? OCCLUSION_GUARD_BAND : 0;
  const tiles = planTiles(
    width,
    height,
    maxTile(engine as Engine) - 2 * margin,
  );
  const offsets = jitterOffsets(samples);
  const image = new Uint8ClampedArray(width * height * 4);
  const savedAlpha = scene.clearColor.a;
  for (const { mesh } of new PickLayers().assign(source.objects())) {
    ImpostorChunks.of(mesh)?.selectLod(() => Number.POSITIVE_INFINITY);
  }
  try {
    if (options.transparent) scene.clearColor.a = 0;
    for (const tile of tiles) {
      const rendered = guarded(tile, margin);
      const sums = await renderTile(source, rendered, samples, (s) =>
        Matrix.FromArray(
          tileProjection(full, { width, height }, rendered, offsets[s]),
        ),
      );
      writeTile(image, width, tile, rendered, sums, samples);
    }
  } finally {
    camera.unfreezeProjectionMatrix();
    scene.updateTransformMatrix(true);
    scene.clearColor.a = savedAlpha;
  }
  return { width, height, data: image };
}

/** The tile's `samples` renders, summed per channel (GL row order). */
async function renderTile(
  source: CaptureSource,
  tile: Tile,
  samples: number,
  projection: (sample: number) => Matrix,
): Promise<Float32Array> {
  const { scene, camera, occlusion } = source;
  const color = byteTarget(scene, "molvis_capture", tile, true);
  color.renderList = scene.meshes.slice();
  // The canvas hides chunked layers by layer mask: honour it here too.
  color.forceLayerMaskCheck = true;
  color.activeCamera = camera;
  const raw = occlusion
    ? occlusionTarget(
        scene,
        "molvis_capture_occlusion",
        tile.width,
        tile.height,
      )
    : null;
  const composed = occlusion
    ? byteTarget(scene, "molvis_capture_composed", tile, false)
    : null;
  const sums = new Float32Array(tile.width * tile.height * 4);
  try {
    for (let s = 0; s < samples; s++) {
      camera.freezeProjectionMatrix(projection(s));
      scene.updateTransformMatrix(true);
      color.render(false, false);
      let out = color;
      if (occlusion && raw && composed) {
        occlusion.renderer.sample(raw, s, occlusion.terms);
        occlusion.renderer.compose(composed, color, raw);
        out = composed;
      }
      const pixels = await out.readPixels();
      if (!pixels) throw new Error("capture: could not read a tile back");
      const bytes = new Uint8Array(
        pixels.buffer,
        pixels.byteOffset,
        pixels.byteLength,
      );
      for (let i = 0; i < sums.length; i++) sums[i] += bytes[i];
    }
  } finally {
    color.dispose();
    raw?.dispose();
    composed?.dispose();
  }
  return sums;
}

function byteTarget(
  scene: Scene,
  name: string,
  tile: Tile,
  depth: boolean,
): RenderTargetTexture {
  return new RenderTargetTexture(
    name,
    { width: tile.width, height: tile.height },
    scene,
    false,
    true,
    Constants.TEXTURETYPE_UNSIGNED_BYTE,
    false,
    Constants.TEXTURE_NEAREST_SAMPLINGMODE,
    depth,
    false,
  );
}

function maxTile(engine: Engine): number {
  const caps = engine.getCaps();
  return Math.min(
    MAX_CAPTURE_TILE,
    caps.maxTextureSize,
    caps.maxRenderTextureSize ?? caps.maxTextureSize,
  );
}

function fixedFov(camera: Camera): "vertical" | "horizontal" | null {
  if (camera.mode !== Camera.PERSPECTIVE_CAMERA) return null;
  return camera.fovMode === Camera.FOVMODE_HORIZONTAL_FIXED
    ? "horizontal"
    : "vertical";
}

/** Encode a capture as a data URL (PNG unless `mimeType` says otherwise). */
export function encodeImage(
  image: CapturedImage,
  mimeType = "image/png",
  quality?: number,
): string {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("capture: no 2D canvas to encode with");
  context.putImageData(
    new ImageData(
      image.data as Uint8ClampedArray<ArrayBuffer>,
      image.width,
      image.height,
    ),
    0,
    0,
  );
  return canvas.toDataURL(mimeType, quality);
}
