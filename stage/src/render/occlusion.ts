import {
  Color4,
  Constants,
  type Effect,
  EffectRenderer,
  EffectWrapper,
  RenderTargetTexture,
  type Scene,
  type Texture,
  Vector3,
} from "@babylonjs/core";
import {
  type ImpostorMaterialHost,
  viewLightDirection,
} from "../artist/material_factory";
import type { MolecularObject } from "../scene/molecular_object";
import {
  OCCLUSION_BLEND_SHADER,
  OCCLUSION_COMPOSITE_SHADER,
  OCCLUSION_SHADER,
  registerOcclusionShaders,
} from "../shaders/occlusion";
import { ImpostorGBuffer } from "./gbuffer";

/** Which terms the occlusion pass computes. */
export interface OcclusionTerms {
  readonly ao: boolean;
  readonly shadows: boolean;
}

/** Ambient occlusion reach (Å) — about one bonded neighbour. */
export const AO_RADIUS = 2.0;
/** Share of ambient light a fully enclosed point loses. */
export const AO_STRENGTH = 0.85;
/** Share of light a shadowed point loses. */
export const SHADOW_STRENGTH = 0.45;
/** How far (Å) a shadow ray looks for an occluder. */
export const SHADOW_LENGTH = 12;
/** Light direction jitter per sample: the size of the penumbra. */
export const LIGHT_SPREAD = 0.12;
/** Still frames averaged before the viewport occlusion stops refining. */
export const MAX_ACCUMULATED_SAMPLES = 64;

/**
 * Ambient occlusion and soft shadows of the impostor layers, one noisy
 * sample at a time (see `shaders/occlusion.ts`): the viewport averages
 * samples over still frames ({@link OcclusionPass}), a capture over its
 * supersamples ({@link captureImage}).
 */
export class OcclusionRenderer {
  private readonly gbuffer: ImpostorGBuffer;
  private readonly renderer: EffectRenderer;
  private readonly occlusion: EffectWrapper;
  private readonly blend: EffectWrapper;
  private readonly composite: EffectWrapper;
  private readonly light = new Vector3();

  constructor(
    private readonly scene: Scene,
    objects: () => readonly MolecularObject[],
    private readonly host: ImpostorMaterialHost,
  ) {
    registerOcclusionShaders();
    const engine = scene.getEngine();
    this.gbuffer = new ImpostorGBuffer(scene, objects, host);
    this.renderer = new EffectRenderer(engine);
    this.occlusion = new EffectWrapper({
      engine,
      name: OCCLUSION_SHADER,
      fragmentShader: OCCLUSION_SHADER,
      useShaderStore: true,
      uniformNames: [
        "projection",
        "uSample",
        "uAoRadius",
        "uAoStrength",
        "uShadowStrength",
        "uShadowLength",
        "uLightSpread",
        "uLightDir",
      ],
      samplerNames: ["gbufferSampler"],
    });
    this.blend = new EffectWrapper({
      engine,
      name: OCCLUSION_BLEND_SHADER,
      fragmentShader: OCCLUSION_BLEND_SHADER,
      useShaderStore: true,
      uniformNames: ["uReset", "uMaxSamples"],
      samplerNames: ["currentSampler", "historySampler"],
    });
    this.composite = new EffectWrapper({
      engine,
      name: OCCLUSION_COMPOSITE_SHADER,
      fragmentShader: OCCLUSION_COMPOSITE_SHADER,
      useShaderStore: true,
      samplerNames: ["textureSampler", "occlusionSampler"],
    });
  }

  /** Whether the shaders compiled; a sample before that draws nothing. */
  isReady(): boolean {
    return [this.occlusion, this.blend, this.composite].every((wrapper) =>
      wrapper.isReady(),
    );
  }

  /**
   * One occlusion sample of the current view into `target`: ao, shadow,
   * depth per pixel. `index` rotates the AO kernel and the light.
   */
  sample(target: RenderTargetTexture, index: number, terms: OcclusionTerms) {
    const gbuffer = this.gbuffer.render(
      target.getRenderWidth(),
      target.getRenderHeight(),
    );
    const projection = this.scene.getProjectionMatrix();
    const light = viewLightDirection(this.host, this.light);
    this.run(this.occlusion, target, (effect) => {
      effect.setTexture("gbufferSampler", gbuffer);
      effect.setMatrix("projection", projection);
      effect.setFloat("uSample", index);
      effect.setFloat("uAoRadius", AO_RADIUS);
      effect.setFloat("uAoStrength", terms.ao ? AO_STRENGTH : 0);
      effect.setFloat("uShadowStrength", terms.shadows ? SHADOW_STRENGTH : 0);
      effect.setFloat("uShadowLength", SHADOW_LENGTH);
      effect.setFloat("uLightSpread", LIGHT_SPREAD);
      effect.setVector3("uLightDir", light);
    });
  }

  /** `history` with `current` folded in, into `target`; `reset` drops history. */
  accumulate(
    target: RenderTargetTexture,
    current: Texture,
    history: Texture,
    reset: boolean,
  ): void {
    this.run(this.blend, target, (effect) => {
      effect.setTexture("currentSampler", current);
      effect.setTexture("historySampler", history);
      effect.setFloat("uReset", reset ? 1 : 0);
      effect.setFloat("uMaxSamples", MAX_ACCUMULATED_SAMPLES);
    });
  }

  /** `color` darkened by `occlusion`, into `target`. */
  compose(target: RenderTargetTexture, color: Texture, occlusion: Texture) {
    this.run(this.composite, target, (effect) => {
      effect.setTexture("textureSampler", color);
      effect.setTexture("occlusionSampler", occlusion);
    });
  }

  dispose(): void {
    this.gbuffer.dispose();
    this.occlusion.dispose();
    this.blend.dispose();
    this.composite.dispose();
    this.renderer.dispose();
  }

  /** Draw `wrapper` into `target`; `bind` sets uniforms once it is bound. */
  private run(
    wrapper: EffectWrapper,
    target: RenderTargetTexture,
    bind: (effect: Effect) => void,
  ): void {
    // Not compiled yet: render would skip the draw and leave `bind` queued.
    if (!wrapper.isReady()) return;
    wrapper.onApplyObservable.addOnce(() => bind(wrapper.effect));
    this.renderer.render(wrapper, target);
  }
}

/** An RGBA float target for occlusion samples and their running mean. */
export function occlusionTarget(
  scene: Scene,
  name: string,
  width: number,
  height: number,
): RenderTargetTexture {
  const texture = new RenderTargetTexture(
    name,
    { width, height },
    scene,
    false,
    true,
    Constants.TEXTURETYPE_HALF_FLOAT,
    false,
    Constants.TEXTURE_NEAREST_SAMPLINGMODE,
    false,
    false,
  );
  texture.clearColor = new Color4(1, 1, 0, 0);
  texture.wrapU = Constants.TEXTURE_CLAMP_ADDRESSMODE;
  texture.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
  return texture;
}
