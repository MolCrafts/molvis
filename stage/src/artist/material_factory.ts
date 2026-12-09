import {
  Color3,
  Engine,
  type Matrix,
  type Mesh,
  type Scene,
  ShaderMaterial,
  Vector3,
} from "@babylonjs/core";
import type { MolvisApp } from "../app";
import type { ShadingMode } from "./material";
import {
  getImpostorMaterialSpec,
  type ImpostorMaterialSpec,
  type ImpostorTarget,
} from "./material_spec";

export type ImpostorMaterialHost = {
  styleManager: Pick<MolvisApp["styleManager"], "getMaterial">;
  settings: Pick<MolvisApp["settings"], "getLighting" | "getEffects">;
  config: Pick<MolvisApp["config"], "useRightHandedSystem">;
  world: { picker?: { isPicking: boolean } };
};

// Reuse lighting scratch values across material binds.
const TMP_LIGHT_DIR = new Vector3();
const TMP_BACKGROUND = new Color3();

/**
 * Create the impostor shader material for atom or bond rendering.
 */
export function createImpostorMaterial(
  target: ImpostorTarget,
  scene: Scene,
  app: ImpostorMaterialHost,
  variant?: ImpostorVariant,
): ShaderMaterial {
  const spec = getImpostorMaterialSpec(target);

  const material = new ShaderMaterial(
    variant ? variantMaterialName(target, variant) : spec.materialName,
    scene,
    {
      vertex: spec.shaderName,
      fragment: spec.shaderName,
    },
    {
      attributes: spec.attributes,
      uniforms: spec.uniforms,
      // The G-buffer stores depth in alpha: blending would corrupt it.
      needAlphaBlending: variant !== "gbuffer",
      defines: variant ? [VARIANT_DEFINES[variant]] : [],
    },
  );

  material.backFaceCulling = false;
  material.alphaMode =
    variant === "gbuffer" ? Engine.ALPHA_DISABLE : Engine.ALPHA_COMBINE;
  material.disableDepthWrite = false;
  material.forceDepthWrite = true;

  syncImpostorMaterialUniforms(material, scene, target, app);

  // Straight to the bound effect: Babylon notifies onBind after it uploaded
  // the material's stored uniforms (and skips that for the next mesh of the
  // same material), so stored values would reach the draw after this one —
  // a capture that sets a tile projection would render the previous one.
  material.onBindObservable.add(() => {
    const effect = material.getEffect();
    if (effect) syncImpostorMaterialUniforms(effect, scene, target, app);
  });

  return material;
}

/**
 * Variants of an impostor material — same uniforms and buffers:
 * - `far`: the distant LOD, without per-pixel depth, outline or specular
 *   (`FAR_LOD` in the impostor shaders);
 * - `gbuffer`: writes the view-space normal and depth of opaque surfaces,
 *   for ambient occlusion and shadows (`GBUFFER`).
 */
export type ImpostorVariant = "far" | "gbuffer";

const VARIANT_DEFINES: Record<ImpostorVariant, string> = {
  far: "#define FAR_LOD",
  gbuffer: "#define GBUFFER",
};

export function variantMaterialName(
  target: ImpostorTarget,
  variant: ImpostorVariant,
): string {
  return `${getImpostorMaterialSpec(target).materialName}_${variant}`;
}

/** Where impostor uniforms go: a material's stored values or a bound effect. */
interface UniformSink {
  setFloat(name: string, value: number): unknown;
  setMatrix(name: string, value: Matrix): unknown;
  setColor3(name: string, value: Color3): unknown;
  setVector3(name: string, value: Vector3): unknown;
}

export function syncImpostorMaterialUniforms(
  material: UniformSink,
  scene: Scene,
  target: ImpostorTarget,
  app: ImpostorMaterialHost,
): void {
  material.setMatrix("view", scene.getViewMatrix());
  material.setMatrix("projection", scene.getProjectionMatrix());
  material.setFloat("uPickingEnabled", app.world.picker?.isPicking ? 1.0 : 0.0);
  const surface = app.styleManager.getMaterial(target);
  const effects = app.settings.getEffects();
  TMP_BACKGROUND.set(
    scene.clearColor.r,
    scene.clearColor.g,
    scene.clearColor.b,
  );
  material.setColor3("backgroundColor", TMP_BACKGROUND);
  material.setFloat("materialShadingMode", shadingModeValue(surface.shading));
  material.setFloat("materialSpecular", surface.specular);
  material.setFloat("materialSpecularPower", surface.specularPower);
  material.setFloat(
    "outlineWidth",
    effects.outlineEnabled
      ? target === "atom"
        ? effects.atomOutline
        : effects.bondOutline
      : 0,
  );
  applyLightingUniforms(material, app);
}

function shadingModeValue(mode: ShadingMode): number {
  if (mode === "illustrative") return 1;
  if (mode === "flat") return 2;
  return 0;
}

function applyLightingUniforms(
  material: UniformSink,
  app: ImpostorMaterialHost,
): void {
  const lighting = app.settings.getLighting();
  material.setVector3("lightDir", viewLightDirection(app, TMP_LIGHT_DIR));
  material.setFloat("lightAmbient", lighting.ambient);
  material.setFloat("lightDiffuse", lighting.diffuse);
}

/**
 * The key light's direction in view space (towards the light), as the
 * impostor shaders and the occlusion pass light with it.
 */
export function viewLightDirection(
  app: Pick<ImpostorMaterialHost, "settings" | "config">,
  out = new Vector3(),
): Vector3 {
  const [x, y, z] = app.settings.getLighting().lightDir;
  return out.set(x, y, app.config.useRightHandedSystem ? -z : z);
}

/**
 * Maximum time (ms) to wait for a shader to compile before giving up.
 */
const SHADER_COMPILE_TIMEOUT_MS = 10_000;

/**
 * Interval (ms) between readiness polls during shader warmup.
 */
const SHADER_POLL_INTERVAL_MS = 16;

/**
 * Compile a shader material against a mesh, ensuring the **instanced** variant is ready.
 *
 * BabylonJS `forceCompilationAsync` ignores the `useInstances` option for
 * non-submesh materials — it calls `isReady()` without the mesh or the flag,
 * so it compiles the non-instanced variant while we need the instanced one
 * (with `#define INSTANCES` / `#define THIN_INSTANCES`).
 *
 * Each call to `isReady(mesh, true)` triggers the engine to enqueue the
 * instanced effect for compilation if it hasn't been yet. We poll until the
 * GPU is done or the timeout fires.
 */
export function compileShaderMaterial(
  mesh: Mesh,
  material: ShaderMaterial | null,
  spec: ImpostorMaterialSpec,
): Promise<void> {
  if (!material) {
    return Promise.reject(
      new Error(`Missing shader material for ${spec.target}s`),
    );
  }

  if (material.isReady(mesh, true)) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    const start = performance.now();

    const poll = () => {
      if (material.isReady(mesh, true)) {
        resolve();
        return;
      }
      if (performance.now() - start > SHADER_COMPILE_TIMEOUT_MS) {
        const effect = material.getEffect();
        const compilationError = effect?.getCompilationError();
        const details = [
          `target=${spec.target}`,
          `shader=${spec.shaderName}`,
          `mesh=${mesh.name}`,
          `attributes=${spec.attributes.join(",")}`,
        ];
        if (compilationError) {
          details.push(`compilationError=${compilationError}`);
        }
        reject(
          new Error(
            `Shader material "${material.name}" did not compile within ${SHADER_COMPILE_TIMEOUT_MS}ms (${details.join("; ")})`,
          ),
        );
        return;
      }
      setTimeout(poll, SHADER_POLL_INTERVAL_MS);
    };

    setTimeout(poll, SHADER_POLL_INTERVAL_MS);
  });
}
