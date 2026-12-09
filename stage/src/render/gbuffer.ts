import {
  Color4,
  Constants,
  RenderTargetTexture,
  type Scene,
  type ShaderMaterial,
} from "@babylonjs/core";
import { ImpostorChunks } from "../artist/impostor_chunks";
import {
  createImpostorMaterial,
  type ImpostorMaterialHost,
  variantMaterialName,
} from "../artist/material_factory";
import type { ImpostorTarget } from "../artist/material_spec";
import type { MolecularObject } from "../scene/molecular_object";
import { PICK_TARGET, PickLayers } from "../scene/pick_layers";

/**
 * The view-space normal (rgb) and depth (a) of the opaque atom and bond
 * surfaces, drawn with the impostor shaders themselves (`GBUFFER` variant):
 * the depth of a sphere or a stick, not of the quad that carries it. Babylon's
 * own depth and geometry renderers draw the quads, which is why its SSAO saw
 * flat cards. Alpha 0 = nothing opaque there.
 */
export class ImpostorGBuffer {
  private texture: RenderTargetTexture | null = null;
  private readonly layers = new PickLayers();

  constructor(
    private readonly scene: Scene,
    private readonly objects: () => readonly MolecularObject[],
    private readonly host: ImpostorMaterialHost,
  ) {}

  /** Draw the G-buffer at `width × height` with the scene's camera. */
  render(width: number, height: number): RenderTargetTexture {
    const texture = this.target(width, height);
    texture.renderList = [];
    for (const { target, mesh } of this.layers.assign(this.objects())) {
      const material = this.material(
        target === PICK_TARGET.atom ? "atom" : "bond",
      );
      const parts = ImpostorChunks.of(mesh)?.parts() ?? [];
      for (const part of parts.length > 0 ? parts : [{ mesh }]) {
        texture.renderList.push(part.mesh);
        texture.setMaterialForRendering(part.mesh, material);
      }
    }
    texture.activeCamera = this.scene.activeCamera;
    texture.render(false, false);
    return texture;
  }

  dispose(): void {
    this.texture?.dispose();
    this.texture = null;
  }

  private target(width: number, height: number): RenderTargetTexture {
    const current = this.texture;
    if (
      current &&
      current.getRenderWidth() === width &&
      current.getRenderHeight() === height
    ) {
      return current;
    }
    current?.dispose();
    const caps = this.scene.getEngine().getCaps();
    const texture = new RenderTargetTexture(
      "molvis_gbuffer",
      { width, height },
      this.scene,
      false,
      true,
      // Depth in Å needs more than half-float precision far from the origin.
      caps.textureFloatRender
        ? Constants.TEXTURETYPE_FLOAT
        : Constants.TEXTURETYPE_HALF_FLOAT,
      false,
      Constants.TEXTURE_NEAREST_SAMPLINGMODE,
      true,
      false,
    );
    texture.clearColor = new Color4(0, 0, 0, 0);
    texture.wrapU = Constants.TEXTURE_CLAMP_ADDRESSMODE;
    texture.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
    this.texture = texture;
    return texture;
  }

  private material(target: ImpostorTarget): ShaderMaterial {
    const existing = this.scene.getMaterialByName(
      variantMaterialName(target, "gbuffer"),
    ) as ShaderMaterial | null;
    return (
      existing ??
      createImpostorMaterial(target, this.scene, this.host, "gbuffer")
    );
  }
}
