import {
  type AbstractMesh,
  type Camera,
  Color4,
  Constants,
  RenderTargetTexture,
  type Scene,
  ShaderMaterial,
} from "@babylonjs/core";
import { ImpostorChunks } from "./artist/impostor_chunks";
import { isRibbonMeshMeta } from "./artist/ribbon/ribbon_renderer";
import type { EntityMeta } from "./entity_source";
import type { SceneHit } from "./mode/types";
import type { MolecularObject } from "./scene/molecular_object";
import { PICK_TARGET, PickLayers, type PickTarget } from "./scene/pick_layers";

/**
 * Standard ray pick for protein cartoon meshes. Face → residue via the
 * metadata stamped by {@link RibbonRenderer}.
 */
function pickRibbonAt(
  scene: Scene,
  objects: readonly MolecularObject[],
  pointerX: number,
  pointerY: number,
): SceneHit {
  const hit = scene.pick(
    pointerX,
    pointerY,
    (mesh) => isRibbonMeshMeta(mesh.metadata),
    false,
  );
  if (!hit?.hit || hit.faceId === undefined || hit.faceId < 0) {
    return { type: "empty" };
  }
  const mesh = hit.pickedMesh;
  const meta = mesh?.metadata;
  if (!mesh || !isRibbonMeshMeta(meta)) return { type: "empty" };
  const object = objects.find((o) => mesh.isDescendantOf(o.root));
  if (!object) return { type: "empty" };
  const step = Math.floor(hit.faceId / Math.max(1, meta.trisPerStep));
  const resIdx =
    meta.residueOfPoint[
      Math.min(Math.max(0, step), meta.residueOfPoint.length - 1)
    ];
  const ri = Math.min(Math.max(0, resIdx), meta.resNames.length - 1);
  return {
    type: "ribbon",
    object,
    mesh,
    chainId: meta.chainId,
    resName: meta.resNames[ri] ?? "UNK",
    resSeq: meta.resSeqs[ri] ?? 0,
    residueIndex: ri,
  };
}

/**
 * Picking ids fill one RGBA8 texel as a 32-bit integer. The shader writes
 * `base + gl_InstanceID + 1`: each mesh in the pass owns an id range from
 * {@link PickLayers}, and the draw itself supplies the render instance, so no
 * per-instance buffer carries it. Id 0 is the cleared background.
 */
export const MAX_PICK_ID = 2 ** 32 - 1;

export interface NormalizedPickPoint {
  x: number;
  y: number;
}

interface PickerBackend {
  pick(point: NormalizedPickPoint): Promise<SceneHit>;
  readonly isPicking: boolean;
}

class PickCoordinator {
  constructor(
    private readonly scene: Scene,
    private readonly objects: () => readonly MolecularObject[],
    private readonly backend: PickerBackend,
  ) {}

  public async pick(pointerX: number, pointerY: number): Promise<SceneHit> {
    if (!Number.isFinite(pointerX) || !Number.isFinite(pointerY)) {
      return { type: "empty" };
    }
    const point = this.normalizePointer(pointerX, pointerY);
    const impostorHit = await this.backend.pick(point);
    if (impostorHit.type !== "empty") return impostorHit;
    // Ribbon meshes are ordinary Babylon meshes (not impostors); ray-pick them
    // when the ID pass hits nothing.
    return pickRibbonAt(this.scene, this.objects(), pointerX, pointerY);
  }

  public get isPicking(): boolean {
    return this.backend.isPicking;
  }

  // Keep this aligned with Babylon's CreatePickingRayToRef transform.
  private normalizePointer(
    pointerX: number,
    pointerY: number,
  ): NormalizedPickPoint {
    const engine = this.scene.getEngine();
    const levelInv = 1 / engine.getHardwareScalingLevel();

    let x = pointerX * levelInv;
    let y = pointerY * levelInv;

    const camera = (this.scene.cameraToUseForPointers ??
      this.scene.activeCamera) as Camera | null;
    if (camera) {
      const renderWidth = engine.getRenderWidth();
      const renderHeight = engine.getRenderHeight();
      const global = camera.viewport.toGlobal(renderWidth, renderHeight);
      x -= global.x;
      y -= renderHeight - global.y - global.height;
    }

    return { x, y };
  }
}

class IdPassPickerBackend implements PickerBackend {
  private readonly objects: () => readonly MolecularObject[];
  private scene: Scene;
  private readonly layers = new PickLayers();
  /** Base id of each mesh in the current pass, read on bind. */
  private baseOf = new Map<AbstractMesh, number>();
  private pickingTexture: RenderTargetTexture | null = null;
  private _pickingEnabled = false;
  private _pickInProgress = false;
  private atomPickingMaterial: ShaderMaterial | null = null;
  private bondPickingMaterial: ShaderMaterial | null = null;

  constructor(objects: () => readonly MolecularObject[], scene: Scene) {
    this.objects = objects;
    this.scene = scene;
  }

  /**
   * Pick top-most object at normalized render-space coordinates.
   * Returns SceneHit with type 'empty' if nothing hit.
   */
  public async pick(point: NormalizedPickPoint): Promise<SceneHit> {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      return { type: "empty" };
    }
    if (this._pickInProgress) {
      return { type: "empty" };
    }
    if (!this.ensureTexture()) {
      return { type: "empty" };
    }
    this.ensurePickingMaterials();
    this._pickInProgress = true;

    try {
      const engine = this.scene.getEngine();
      const canvas = engine.getRenderingCanvas();
      if (!canvas) return { type: "empty" };

      const texture = this.pickingTexture;
      if (!texture) return { type: "empty" };
      const texWidth = texture.getRenderWidth();
      const texHeight = texture.getRenderHeight();

      // Perform render
      this.renderPickingScene();

      // Coordinates are already normalized by the coordinator.
      const glX = Math.min(texWidth - 1, Math.max(0, Math.floor(point.x)));
      const glY = Math.min(
        texHeight - 1,
        Math.max(0, texHeight - Math.floor(point.y) - 1),
      );

      // Async read from the texture
      const rttWrapper = texture.renderTarget;
      if (rttWrapper) {
        engine.bindFramebuffer(rttWrapper);
      }

      const buffer = await engine.readPixels(glX, glY, 1, 1);

      if (rttWrapper) {
        engine.unBindFramebuffer(rttWrapper);
      }

      if (!buffer) return { type: "empty" };
      const data = new Uint8Array(
        buffer.buffer,
        buffer.byteOffset,
        buffer.byteLength,
      );

      const id = decodePickId(data);
      if (id === null) return { type: "empty" };
      const picked = this.layers.resolve(id);
      if (!picked) return { type: "empty" };
      const { layer, instance: thinId } = picked;
      const { object, mesh } = layer;

      const meta =
        object.sceneIndex.getMeta(mesh.uniqueId, thinId) ??
        synthesizeMetaFromBuffers(object, layer.target, thinId);
      if (!meta) return { type: "empty" };

      if (meta.type === "atom") {
        return {
          type: "atom",
          object,
          mesh,
          thinInstanceIndex: thinId,
          metadata: meta,
        };
      }
      if (meta.type === "bond") {
        return {
          type: "bond",
          object,
          mesh,
          thinInstanceIndex: thinId,
          metadata: meta,
        };
      }
      return { type: "empty" };
    } finally {
      this._pickInProgress = false;
    }
  }

  /**
   * Create or resize RTT if needed.
   */
  private ensureTexture(): boolean {
    const engine = this.scene.getEngine();
    const width = engine.getRenderWidth();
    const height = engine.getRenderHeight();

    if (
      this.pickingTexture &&
      (this.pickingTexture.getRenderWidth() !== width ||
        this.pickingTexture.getRenderHeight() !== height)
    ) {
      this.pickingTexture.dispose();
      this.pickingTexture = null;
    }

    if (!this.pickingTexture) {
      this.pickingTexture = new RenderTargetTexture(
        "pickingTexture",
        { width, height },
        this.scene,
        false, // No generate mipmaps
        true, // Do not change aspect ratio
        Constants.TEXTURETYPE_UNSIGNED_BYTE,
        false, // isCube
        undefined,
        true, // generateDepthBuffer (Required for correct depth testing)
        false, // generateStencilBuffer
      );
      // Id 0 = no hit. Left unset, the pass clears to the scene background,
      // and an opaque black one reads as id 255: a hit on the first layer.
      this.pickingTexture.clearColor = new Color4(0, 0, 0, 0);
    }
    return true;
  }

  private ensurePickingMaterials() {
    if (!this.atomPickingMaterial) {
      this.atomPickingMaterial = new ShaderMaterial(
        "atomMat_picking",
        this.scene,
        { vertex: "sphereImpostor", fragment: "sphereImpostor" },
        {
          attributes: [
            "position",
            "uv",
            "instanceData",
            "instanceColor",
            "instanceStyle",
          ],
          uniforms: [
            "view",
            "projection",
            "uPickingEnabled",
            "uPickBaseHi",
            "uPickBaseLo",
          ],
          defines: ["#define PICKING"],
        },
      );
      this.atomPickingMaterial.backFaceCulling = false;
      this.atomPickingMaterial.alphaMode = Constants.ALPHA_DISABLE;
      this.atomPickingMaterial.disableDepthWrite = false;

      bindPickUniforms(
        this.atomPickingMaterial,
        this.scene,
        (mesh) => this.baseOf.get(mesh) ?? 0,
      );
    }

    if (!this.bondPickingMaterial) {
      this.bondPickingMaterial = new ShaderMaterial(
        "bondMat_picking",
        this.scene,
        { vertex: "bondImpostor", fragment: "bondImpostor" },
        {
          attributes: [
            "position",
            "uv",
            "instanceData0",
            "instanceData1",
            "instanceColor0",
            "instanceColor1",
            "instanceSplit",
          ],
          uniforms: [
            "view",
            "projection",
            "uPickingEnabled",
            "uPickBaseHi",
            "uPickBaseLo",
          ],
          defines: ["#define PICKING"],
        },
      );
      this.bondPickingMaterial.backFaceCulling = false;
      this.bondPickingMaterial.alphaMode = Constants.ALPHA_DISABLE;
      this.bondPickingMaterial.disableDepthWrite = false;

      bindPickUniforms(
        this.bondPickingMaterial,
        this.scene,
        (mesh) => this.baseOf.get(mesh) ?? 0,
      );
    }
  }

  /**
   * Render the scene in picking mode.
   * Uses MeshRegistry to get known atom/bond meshes directly.
   */
  private renderPickingScene() {
    if (!this.pickingTexture) return;

    this._pickingEnabled = true;

    const texture = this.pickingTexture;
    texture.renderList = [];
    this.baseOf = new Map();
    for (const { base, target, mesh } of this.layers.assign(this.objects())) {
      const material =
        target === PICK_TARGET.atom
          ? this.atomPickingMaterial
          : this.bondPickingMaterial;
      if (!material) continue;
      // A chunked layer draws through its chunks; instance i of a chunk is
      // layer slot offset + i.
      const parts = ImpostorChunks.of(mesh)?.parts() ?? [];
      for (const part of parts.length > 0 ? parts : [{ mesh, offset: 0 }]) {
        texture.renderList.push(part.mesh);
        texture.setMaterialForRendering(part.mesh, material);
        this.baseOf.set(part.mesh, base + part.offset);
      }
    }

    this.pickingTexture.render(false, false);

    this._pickingEnabled = false;
  }

  public get isPicking(): boolean {
    return this._pickingEnabled;
  }
}

/**
 * Last-resort meta when the registry lookup misses (e.g. edit-pool /
 * post-commit index drift). Reads the GPU instance buffer so hover
 * still shows *something* rather than silently going blank.
 */
function synthesizeMetaFromBuffers(
  object: MolecularObject,
  target: PickTarget,
  thinId: number,
): EntityMeta | null {
  const registry = object.sceneIndex.meshRegistry;
  if (target === PICK_TARGET.atom) {
    const atomState = registry.getAtomState();
    if (!atomState) return null;
    const total = atomState.getTotalCount();
    if (thinId < 0 || thinId >= total) return null;
    const data = atomState.buffers.get("instanceData")?.data;
    if (!data) return null;
    const o = thinId * 4;
    const atomId = atomState.getIdByIndex(thinId) ?? thinId;
    return {
      type: "atom",
      atomId,
      element: "",
      position: { x: data[o], y: data[o + 1], z: data[o + 2] },
    };
  }

  const bondState = registry.getBondState();
  if (!bondState) return null;
  const total = bondState.getTotalCount();
  if (thinId < 0 || thinId >= total) return null;
  const d0 = bondState.buffers.get("instanceData0")?.data;
  const d1 = bondState.buffers.get("instanceData1")?.data;
  if (!d0 || !d1) return null;
  const o = thinId * 4;
  const cx = d0[o];
  const cy = d0[o + 1];
  const cz = d0[o + 2];
  const dx = d1[o];
  const dy = d1[o + 1];
  const dz = d1[o + 2];
  const half = d1[o + 3] * 0.5;
  const bondId = bondState.getIdByIndex(thinId) ?? thinId;
  return {
    type: "bond",
    bondId,
    atomId1: -1,
    atomId2: -1,
    bondType: 1,
    bondNumber: 1,
    start: { x: cx - dx * half, y: cy - dy * half, z: cz - dz * half },
    end: { x: cx + dx * half, y: cy + dy * half, z: cz + dz * half },
  };
}

export class Picker {
  private readonly coordinator: PickCoordinator;

  /** `objects` lists the scene's objects at pick time. */
  constructor(objects: () => readonly MolecularObject[], scene: Scene) {
    const backend = new IdPassPickerBackend(objects, scene);
    this.coordinator = new PickCoordinator(scene, objects, backend);
  }

  public async pick(pointerX: number, pointerY: number): Promise<SceneHit> {
    return this.coordinator.pick(pointerX, pointerY);
  }

  public get isPicking(): boolean {
    return this.coordinator.isPicking;
  }
}

/**
 * Decode one RGBA8 picking texel: the shader writes the 32-bit pick id most
 * significant byte first. `null` for the cleared background (id 0).
 */
export function decodePickId(rgba: ArrayLike<number>): number | null {
  const id =
    ((rgba[0] << 24) | (rgba[1] << 16) | (rgba[2] << 8) | rgba[3]) >>> 0;
  return id === 0 ? null : id;
}

/**
 * A layer's base id as the two 16-bit halves the shader rebuilds it from;
 * a float uniform holds each half exactly.
 */
/**
 * Give each mesh the picking material draws its own id base. The values go
 * straight to the bound effect: Babylon notifies `onBindObservable` after it
 * uploaded the material's stored uniforms, and skips that upload when the
 * same material draws the next mesh — a stored `setFloat` would reach the
 * mesh after, so every chunk or object but the first would pick as its
 * predecessor.
 */
export function bindPickUniforms(
  material: ShaderMaterial,
  scene: Scene,
  baseOf: (mesh: AbstractMesh) => number,
): void {
  material.onBindObservable.add((mesh) => {
    const effect = material.getEffect();
    if (!effect) return;
    const [hi, lo] = splitPickBase(baseOf(mesh));
    effect.setFloat("uPickBaseHi", hi);
    effect.setFloat("uPickBaseLo", lo);
    effect.setMatrix("view", scene.getViewMatrix());
    effect.setMatrix("projection", scene.getProjectionMatrix());
    effect.setFloat("uPickingEnabled", 1.0);
  });
}

export function splitPickBase(base: number): [hi: number, lo: number] {
  return [Math.floor(base / 65_536), base % 65_536];
}
