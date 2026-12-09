import {
  Constants,
  type Effect,
  Matrix,
  MeshBuilder,
  NullEngine,
  Scene,
  type ShaderMaterial,
} from "@babylonjs/core";
import { expect, it } from "@rstest/core";
import {
  createImpostorMaterial,
  syncImpostorMaterialUniforms,
} from "../../src/artist/material_factory";

function host() {
  return {
    styleManager: {
      getMaterial: (target: string) => ({
        shading: "lit" as const,
        specular: target === "atom" ? 0.8 : 0.1,
        specularPower: target === "atom" ? 64 : 4,
      }),
    },
    settings: {
      getLighting: () => ({
        lightDir: [0.5, 0.5, -1] as [number, number, number],
        ambient: 0.4,
        diffuse: 0.4,
      }),
      getEffects: () => ({
        outlineEnabled: true,
        atomOutline: 0.12,
        bondOutline: 0.2,
        ssao: false,
        shadows: false,
        dof: false,
      }),
    },
    config: { useRightHandedSystem: true },
    world: { picker: { isPicking: true } },
  };
}

it("binds the projection of the draw it is bound for, not of the one before", () => {
  const scene = new Scene(new NullEngine());
  const material = createImpostorMaterial("atom", scene, host());
  const matrices = new Map<string, Matrix>();
  const effect = {
    setFloat() {},
    setColor3() {},
    setVector3() {},
    setMatrix: (name: string, value: Matrix) => matrices.set(name, value),
  };
  material.getEffect = () => effect as unknown as Effect;
  const mesh = MeshBuilder.CreatePlane("atoms", {}, scene);
  // A capture sets a tile's projection just before it renders: ShaderMaterial
  // has already uploaded its stored uniforms when onBind fires.
  const tile = Matrix.Scaling(2, 3, 1);
  scene.setTransformMatrix(Matrix.Identity(), tile);
  material.onBindObservable.notifyObservers(mesh);
  expect(matrices.get("projection")?.m).toEqual(tile.m);
});

it("writes a G-buffer without blending its depth channel", () => {
  const scene = new Scene(new NullEngine());
  const material = createImpostorMaterial("bond", scene, host(), "gbuffer");
  expect(material.name).toBe("bondMat_impostor_gbuffer");
  expect(material.needAlphaBlending()).toBe(false);
  expect(material.alphaMode).toBe(Constants.ALPHA_DISABLE);
});

it("binds each surface independently while preserving lighting and picking", () => {
  const floats = new Map<string, number>();
  const material = {
    setFloat: (key: string, value: number) => floats.set(key, value),
    setMatrix() {},
    setColor3() {},
    setVector3() {},
  } as unknown as ShaderMaterial;
  const scene = {
    getViewMatrix: () => Matrix.Identity(),
    getProjectionMatrix: () => Matrix.Identity(),
    clearColor: { r: 1, g: 1, b: 1 },
  } as unknown as Scene;
  const app = host();
  syncImpostorMaterialUniforms(material, scene, "atom", app);
  expect(floats.get("materialSpecular")).toBe(0.8);
  expect(floats.get("materialSpecularPower")).toBe(64);
  expect(floats.get("outlineWidth")).toBe(0.12);
  syncImpostorMaterialUniforms(material, scene, "bond", app);
  expect(floats.get("materialSpecular")).toBe(0.1);
  expect(floats.get("outlineWidth")).toBe(0.2);
  expect(floats.get("uPickingEnabled")).toBe(1);
  expect(floats.get("lightAmbient")).toBe(0.4);
});
