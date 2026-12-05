import {
  type AbstractMesh,
  type Camera,
  Constants,
  RenderTargetTexture,
  type Scene,
  ShaderMaterial,
} from "@babylonjs/core";
import type { MolvisApp } from "./app";
import { isRibbonMeshMeta } from "./artist/ribbon/ribbon_renderer";
import type { EntityMeta } from "./entity_source";
import type { SceneHit } from "./mode/types";

/**
 * Standard ray pick for protein cartoon meshes. Face → residue via the
 * metadata stamped by {@link RibbonRenderer}.
 */
function pickRibbonAt(
  scene: Scene,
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
  const step = Math.floor(hit.faceId / Math.max(1, meta.trisPerStep));
  const resIdx =
    meta.residueOfPoint[
      Math.min(Math.max(0, step), meta.residueOfPoint.length - 1)
    ];
  const ri = Math.min(Math.max(0, resIdx), meta.resNames.length - 1);
  return {
    type: "ribbon",
    mesh,
    chainId: meta.chainId,
    resName: meta.resNames[ri] ?? "UNK",
    resSeq: meta.resSeqs[ri] ?? 0,
    residueIndex: ri,
  };
}

/**
 * Picking IDs fill one RGBA8 texel: a 2-bit target (which impostor layer)
 * above a 30-bit render-instance index. Target 0 is reserved so a cleared
 * (all-zero) texel always means "no hit".
 */
export const PICK_TARGET = { atom: 1, bond: 2 } as const;
export type PickTarget = (typeof PICK_TARGET)[keyof typeof PICK_TARGET];

const PICK_INSTANCE_BITS = 30;
const PICK_INSTANCE_SPAN = 2 ** PICK_INSTANCE_BITS;
export const MAX_PICK_INSTANCE = PICK_INSTANCE_SPAN - 1;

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
    return pickRibbonAt(this.scene, pointerX, pointerY);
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
  private app: MolvisApp;
  private scene: Scene;
  private pickingTexture: RenderTargetTexture | null = null;
  private _pickingEnabled = false;
  private _pickInProgress = false;
  private atomPickingMaterial: ShaderMaterial | null = null;
  private bondPickingMaterial: ShaderMaterial | null = null;

  constructor(app: MolvisApp, scene: Scene) {
    this.app = app;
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

      const decoded = decodePickingColor(data);
      if (!decoded) return { type: "empty" };
      const thinId = decoded.instance;

      // All picking now uses the impostor pipeline
      const mesh = this.meshForTarget(decoded.target);
      if (!mesh) return { type: "empty" };

      const meta =
        this.app.world.sceneIndex.getMeta(mesh.uniqueId, thinId) ??
        this.synthesizeMetaFromBuffers(mesh.uniqueId, thinId);
      if (!meta) return { type: "empty" };

      if (meta.type === "atom") {
        return {
          type: "atom",
          mesh,
          thinInstanceIndex: thinId,
          metadata: meta,
        };
      }
      if (meta.type === "bond") {
        return {
          type: "bond",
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
            "instancePickingColor",
          ],
          uniforms: ["view", "projection", "uPickingEnabled"],
        },
      );
      this.atomPickingMaterial.backFaceCulling = false;
      this.atomPickingMaterial.alphaMode = Constants.ALPHA_DISABLE;
      this.atomPickingMaterial.disableDepthWrite = false;

      this.atomPickingMaterial.onBindObservable.add((_mesh) => {
        this.atomPickingMaterial?.setMatrix("view", this.scene.getViewMatrix());
        this.atomPickingMaterial?.setMatrix(
          "projection",
          this.scene.getProjectionMatrix(),
        );
        this.atomPickingMaterial?.setFloat("uPickingEnabled", 1.0);
      });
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
            "instancePickingColor",
          ],
          uniforms: ["view", "projection", "uPickingEnabled"],
        },
      );
      this.bondPickingMaterial.backFaceCulling = false;
      this.bondPickingMaterial.alphaMode = Constants.ALPHA_DISABLE;
      this.bondPickingMaterial.disableDepthWrite = false;

      this.bondPickingMaterial.onBindObservable.add((_mesh) => {
        this.bondPickingMaterial?.setMatrix("view", this.scene.getViewMatrix());
        this.bondPickingMaterial?.setMatrix(
          "projection",
          this.scene.getProjectionMatrix(),
        );
        this.bondPickingMaterial?.setFloat("uPickingEnabled", 1.0);
      });
    }
  }

  /**
   * Render the scene in picking mode.
   * Uses MeshRegistry to get known atom/bond meshes directly.
   */
  private renderPickingScene() {
    if (!this.pickingTexture) return;

    this._pickingEnabled = true;

    const registry = this.app.world.sceneIndex.meshRegistry;
    this.pickingTexture.renderList = [];

    const atomState = registry.getAtomState();
    if (atomState && this.atomPickingMaterial) {
      this.pickingTexture.renderList.push(atomState.mesh);
      this.pickingTexture.setMaterialForRendering(
        atomState.mesh,
        this.atomPickingMaterial,
      );
    }

    const bondState = registry.getBondState();
    if (bondState && this.bondPickingMaterial) {
      this.pickingTexture.renderList.push(bondState.mesh);
      this.pickingTexture.setMaterialForRendering(
        bondState.mesh,
        this.bondPickingMaterial,
      );
    }

    this.pickingTexture.render(false, false);

    this._pickingEnabled = false;
  }

  public get isPicking(): boolean {
    return this._pickingEnabled;
  }

  private meshForTarget(target: PickTarget): AbstractMesh | undefined {
    const registry = this.app.world.sceneIndex.meshRegistry;
    const state =
      target === PICK_TARGET.atom
        ? registry.getAtomState()
        : registry.getBondState();
    return state?.mesh;
  }

  /**
   * Last-resort meta when the registry lookup misses (e.g. edit-pool /
   * post-commit index drift). Reads the GPU instance buffer so hover
   * still shows *something* rather than silently going blank.
   */
  private synthesizeMetaFromBuffers(
    meshUniqueId: number,
    thinId: number,
  ): EntityMeta | null {
    const registry = this.app.world.sceneIndex.meshRegistry;
    const atomState = registry.getAtomState();
    if (atomState && atomState.mesh.uniqueId === meshUniqueId) {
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
    if (bondState && bondState.mesh.uniqueId === meshUniqueId) {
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
    return null;
  }
}

export class Picker {
  private readonly coordinator: PickCoordinator;

  constructor(app: MolvisApp, scene: Scene) {
    const backend = new IdPassPickerBackend(app, scene);
    this.coordinator = new PickCoordinator(scene, backend);
  }

  public async pick(pointerX: number, pointerY: number): Promise<SceneHit> {
    return this.coordinator.pick(pointerX, pointerY);
  }

  public get isPicking(): boolean {
    return this.coordinator.isPicking;
  }
}

function encodePickId(target: PickTarget, instance: number): number {
  if (
    !Number.isInteger(instance) ||
    instance < 0 ||
    instance > MAX_PICK_INSTANCE
  ) {
    throw new RangeError(
      `Picking instance ${instance} is outside 0..${MAX_PICK_INSTANCE}`,
    );
  }
  return target * PICK_INSTANCE_SPAN + instance;
}

/** Encode a picking ID as a normalized RGBA color. */
export function encodePickingColor(
  target: PickTarget,
  instance: number,
): [number, number, number, number] {
  const out = new Float32Array(4);
  encodePickingColorInto(target, instance, out, 0);
  return [out[0], out[1], out[2], out[3]];
}

/**
 * Write picking color directly into a Float32Array at the given offset.
 * Zero-allocation variant for hot buffer-building loops.
 */
export function encodePickingColorInto(
  target: PickTarget,
  instance: number,
  out: Float32Array,
  offset: number,
): void {
  const fullId = encodePickId(target, instance);
  out[offset] = ((fullId >>> 24) & 0xff) / 255.0;
  out[offset + 1] = ((fullId >>> 16) & 0xff) / 255.0;
  out[offset + 2] = ((fullId >>> 8) & 0xff) / 255.0;
  out[offset + 3] = (fullId & 0xff) / 255.0;
}

/** Decode one RGBA8 picking texel; `null` for background or unknown targets. */
export function decodePickingColor(
  rgba: ArrayLike<number>,
): { target: PickTarget; instance: number } | null {
  const fullId =
    ((rgba[0] << 24) | (rgba[1] << 16) | (rgba[2] << 8) | rgba[3]) >>> 0;
  const target = Math.floor(fullId / PICK_INSTANCE_SPAN);
  if (target !== PICK_TARGET.atom && target !== PICK_TARGET.bond) return null;
  return { target, instance: fullId % PICK_INSTANCE_SPAN };
}
