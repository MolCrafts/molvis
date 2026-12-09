import {
  type Buffer,
  type Camera,
  type Material,
  type Mesh,
  MeshBuilder,
  type Observer,
  type Scene,
  Vector3,
} from "@babylonjs/core";
import type { ImpostorTarget } from "./material_spec";

/** Instances per chunk: few enough draws, fine enough culling. */
export const CHUNK_INSTANCES = 1 << 14;

/**
 * A chunk whose atoms project smaller than this many pixels (radius) draws
 * with the far material.
 */
export const FAR_LOD_PIXELS = 2;

/** The layer mask a layer mesh draws with when it is not chunked. */
const DEFAULT_LAYER_MASK = 0x0fffffff;

export interface ChunkBounds {
  readonly min: [number, number, number];
  readonly max: [number, number, number];
  /** Largest instance radius in the chunk. */
  readonly radius: number;
}

/** One chunk's mesh and the layer slot its first instance is. */
export interface ChunkPart {
  readonly mesh: Mesh;
  readonly offset: number;
}

/** Instance buffers as `ImpostorState` holds them. */
type LayerBuffers = ReadonlyMap<string, { readonly data: Float32Array }>;

/**
 * Projected radius in pixels of an instance of `radius` somewhere in a chunk
 * centred at `center` whose bounding sphere has radius `extent`.
 */
export type PixelSize = (
  center: Vector3,
  radius: number,
  extent: number,
) => number;

/**
 * Axis-aligned bounds of slots `[start, start + count)`: atom spheres
 * (`instanceData` = centre, radius), or bond sticks (`instanceData0` =
 * centre, radius; `instanceData1` = axis, length) taken as half a length
 * plus a radius around their centre.
 */
export function chunkBounds(
  target: ImpostorTarget,
  buffers: ReadonlyMap<string, Float32Array>,
  start: number,
  count: number,
): ChunkBounds {
  const centres = buffers.get(
    target === "atom" ? "instanceData" : "instanceData0",
  );
  const axes = target === "bond" ? buffers.get("instanceData1") : undefined;
  if (!centres) throw new Error(`No centres for the ${target} layer`);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let radius = 0;
  for (let i = start; i < start + count; i++) {
    const o = i * 4;
    const r = centres[o + 3];
    const reach = r + (axes ? axes[o + 3] * 0.5 : 0);
    if (r > radius) radius = r;
    for (let k = 0; k < 3; k++) {
      const c = centres[o + k];
      if (c - reach < min[k]) min[k] = c - reach;
      if (c + reach > max[k]) max[k] = c + reach;
    }
  }
  return { min, max, radius };
}

interface Chunk extends ChunkPart {
  radius: number;
}

const BY_LAYER = new WeakMap<Mesh, ImpostorChunks>();

/**
 * Spatial chunks of one impostor layer, for culling and distant LOD.
 *
 * A layer above {@link CHUNK_INSTANCES} instances stops drawing itself
 * (layer mask 0) and draws through child meshes, one per slot range, that
 * read the layer's own persistent GPU buffers at an offset — no copy. Each
 * carries the bounds of its instances, so Babylon frustum-culls it, and a
 * chunk whose atoms project under {@link FAR_LOD_PIXELS} draws with the far
 * material (no per-pixel depth, so early depth testing applies). Chunks
 * follow slot order, which is row order: they are as compact in space as the
 * rows are.
 *
 * Children of the layer: they are enabled, disabled and disposed with it.
 */
export class ImpostorChunks {
  private chunks: Chunk[] = [];
  private sources = new Map<string, Buffer>();
  private readonly lodObserver: Observer<Scene>;

  /** The chunks of `layer`, if it has any. */
  static of(layer: Mesh): ImpostorChunks | undefined {
    return BY_LAYER.get(layer);
  }

  constructor(
    private readonly layer: Mesh,
    private readonly target: ImpostorTarget,
    private readonly farMaterial: () => Material,
  ) {
    BY_LAYER.set(layer, this);
    const scene = layer.getScene();
    this.lodObserver = scene.onBeforeRenderObservable.add(() => {
      const camera = scene.activeCamera;
      if (!camera || this.chunks.length === 0) return;
      this.selectLod(pixelSize(camera, scene.getEngine().getRenderHeight()));
      this.orderFrontToBack(camera.globalPosition);
    });
    layer.onDisposeObservable.addOnce(() => this.dispose());
  }

  /** The chunk meshes and their first slots, for picking; empty when unchunked. */
  parts(): readonly ChunkPart[] {
    return this.chunks;
  }

  /**
   * Bring the chunks in line with the layer after its upload: rebuild them
   * when the instance count or a GPU buffer changed, else refit their bounds.
   */
  sync(buffers: LayerBuffers, total: number): void {
    if (total <= CHUNK_INSTANCES) {
      this.clear();
      this.layer.layerMask = DEFAULT_LAYER_MASK;
      return;
    }
    const arrays = new Map<string, Float32Array>();
    for (const [name, buffer] of buffers) arrays.set(name, buffer.data);
    if (this.stale(arrays, total)) this.rebuild(arrays, total);
    else this.refit(arrays);
    this.layer.layerMask = 0;
  }

  /**
   * Draw each chunk with the layer's material, or the far one when its
   * atoms project under {@link FAR_LOD_PIXELS}.
   */
  selectLod(pixels: PixelSize): void {
    const near = this.layer.material;
    for (const chunk of this.chunks) {
      const sphere = chunk.mesh.getBoundingInfo().boundingSphere;
      const size = pixels(sphere.centerWorld, chunk.radius, sphere.radiusWorld);
      chunk.mesh.material = size < FAR_LOD_PIXELS ? this.farMaterial() : near;
      chunk.mesh.isVisible = this.layer.isVisible;
    }
  }

  /**
   * Draw nearer chunks first, so depth testing rejects what they hide.
   * Babylon draws its transparent queue (impostors blend) by `alphaIndex`,
   * then back to front; each chunk gets a fraction above the layer's index,
   * ranked by distance, which keeps the layer's place among other meshes.
   */
  orderFrontToBack(eye: Vector3): void {
    const distance = new Map<Chunk, number>();
    for (const chunk of this.chunks) {
      const centre = chunk.mesh.getBoundingInfo().boundingSphere.centerWorld;
      distance.set(chunk, Vector3.DistanceSquared(eye, centre));
    }
    const ranked = [...this.chunks].sort(
      (a, b) => (distance.get(a) ?? 0) - (distance.get(b) ?? 0),
    );
    const step = 0.5 / ranked.length;
    ranked.forEach((chunk, rank) => {
      chunk.mesh.alphaIndex = this.layer.alphaIndex + rank * step;
    });
  }

  dispose(): void {
    this.clear();
    this.layer.getScene().onBeforeRenderObservable.remove(this.lodObserver);
    BY_LAYER.delete(this.layer);
  }

  private stale(arrays: Map<string, Float32Array>, total: number): boolean {
    const chunks = Math.ceil(total / CHUNK_INSTANCES);
    if (this.chunks.length !== chunks) return true;
    const last = this.chunks[chunks - 1];
    if (last.offset + last.mesh.forcedInstanceCount !== total) return true;
    for (const name of arrays.keys()) {
      if (this.sources.get(name) !== this.source(name)) return true;
    }
    return false;
  }

  private source(name: string): Buffer | undefined {
    return this.layer.getVertexBuffer(name)?.getWrapperBuffer();
  }

  private rebuild(arrays: Map<string, Float32Array>, total: number): void {
    this.clear();
    const scene = this.layer.getScene();
    for (const name of arrays.keys()) {
      const source = this.source(name);
      if (!source)
        throw new Error(`The ${this.target} layer has no ${name} buffer`);
      this.sources.set(name, source);
    }
    for (let offset = 0; offset < total; offset += CHUNK_INSTANCES) {
      const count = Math.min(CHUNK_INSTANCES, total - offset);
      const mesh = MeshBuilder.CreatePlane(
        `${this.layer.name}_chunk${offset / CHUNK_INSTANCES}`,
        { size: 1 },
        scene,
      );
      for (const [name, source] of this.sources) {
        mesh.setVerticesBuffer(
          source.createVertexBuffer(name, offset * 4, 4, 4, true),
        );
      }
      mesh.parent = this.layer;
      mesh.material = this.layer.material;
      mesh.alphaIndex = this.layer.alphaIndex;
      mesh.isPickable = false;
      mesh.isVisible = this.layer.isVisible;
      mesh.forcedInstanceCount = count;
      const chunk: Chunk = { mesh, offset, radius: 0 };
      this.fit(chunk, arrays);
      this.chunks.push(chunk);
    }
  }

  private refit(arrays: Map<string, Float32Array>): void {
    for (const chunk of this.chunks) this.fit(chunk, arrays);
  }

  private fit(chunk: Chunk, arrays: Map<string, Float32Array>): void {
    const bounds = chunkBounds(
      this.target,
      arrays,
      chunk.offset,
      chunk.mesh.forcedInstanceCount,
    );
    chunk.radius = bounds.radius;
    chunk.mesh
      .getBoundingInfo()
      .reConstruct(
        Vector3.FromArray(bounds.min),
        Vector3.FromArray(bounds.max),
      );
  }

  private clear(): void {
    for (const chunk of this.chunks) chunk.mesh.dispose();
    this.chunks = [];
    this.sources.clear();
  }
}

/** Projected radius in pixels, for a perspective or an orthographic camera. */
function pixelSize(camera: Camera, renderHeight: number): PixelSize {
  if (camera.mode === 1 /* Camera.ORTHOGRAPHIC_CAMERA */) {
    const span = (camera.orthoTop ?? 1) - (camera.orthoBottom ?? -1);
    return (_center, radius) => (radius * renderHeight) / span;
  }
  const focal = renderHeight / (2 * Math.tan(camera.fov / 2));
  const eye = camera.globalPosition;
  return (center, radius, extent) => {
    const distance = Vector3.Distance(eye, center) - extent;
    return distance <= camera.minZ ? Infinity : (radius * focal) / distance;
  };
}
