import {
  type AbstractMesh,
  Color4,
  Effect,
  MeshBuilder,
  NullEngine,
  Scene,
  ShaderMaterial,
} from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import {
  ATOM_IMPOSTOR_SPEC,
  BOND_IMPOSTOR_SPEC,
} from "../src/artist/material_spec";
import {
  bindPickUniforms,
  decodePickId,
  MAX_PICK_ID,
  Picker,
  splitPickBase,
} from "../src/picker";
import { registerImpostorShaders } from "../src/shaders/impostor";

/**
 * The picking shader writes `base + gl_InstanceID + 1` as four bytes, most
 * significant first. This mirrors it.
 */
function rendered(id: number): Uint8Array {
  return Uint8Array.of(
    id >>> 24,
    (id >>> 16) & 255,
    (id >>> 8) & 255,
    id & 255,
  );
}

describe("32-bit pick ids", () => {
  it("round-trips ids across the whole 32-bit range", () => {
    for (const id of [
      1,
      255,
      2 ** 24 - 1,
      2 ** 24,
      2 ** 24 + 7,
      3e9,
      MAX_PICK_ID,
    ]) {
      expect(decodePickId(rendered(id))).toBe(id);
    }
    expect(MAX_PICK_ID).toBe(2 ** 32 - 1);
  });

  it("decodes the cleared background as no hit", () => {
    expect(decodePickId(new Uint8Array(4))).toBeNull();
  });

  it("passes a base to the shader as two exact 16-bit halves", () => {
    for (const base of [0, 65_535, 65_536, 2 ** 24 + 3, MAX_PICK_ID - 1]) {
      const [hi, lo] = splitPickBase(base);
      expect(hi * 65_536 + lo).toBe(base);
      expect(hi).toBeLessThan(65_536);
      expect(lo).toBeLessThan(65_536);
    }
  });

  it("derives the id from the draw, not a per-instance buffer", () => {
    registerImpostorShaders();
    for (const shader of ["sphereImpostor", "bondImpostor"]) {
      const vertex = Effect.ShadersStore[`${shader}VertexShader`];
      expect(vertex).toContain("gl_InstanceID");
      expect(vertex).not.toContain("instancePickingColor");
    }
    for (const spec of [ATOM_IMPOSTOR_SPEC, BOND_IMPOSTOR_SPEC]) {
      expect(JSON.stringify(spec)).not.toContain("instancePickingColor");
    }
  });
});

describe("pick bases on a shared picking material", () => {
  it("reach the bound effect for the mesh being drawn, not the next one", () => {
    const scene = new Scene(new NullEngine());
    const material = new ShaderMaterial("pick", scene, "x", {});
    const set = new Map<string, number>();
    const effect = {
      setFloat: (name: string, value: number) => set.set(name, value),
      setMatrix: () => undefined,
    };
    material.getEffect = () => effect as unknown as Effect;
    const first = MeshBuilder.CreatePlane("chunk0", {}, scene);
    const second = MeshBuilder.CreatePlane("chunk1", {}, scene);
    const bases = new Map<AbstractMesh, number>([
      [first, 5],
      [second, 70_000],
    ]);
    bindPickUniforms(material, scene, (mesh) => bases.get(mesh) ?? 0);

    // Babylon notifies after it uploaded the material's stored uniforms, and
    // skips that upload when the same material draws the next mesh.
    material.onBindObservable.notifyObservers(first);
    expect([set.get("uPickBaseHi"), set.get("uPickBaseLo")]).toEqual(
      splitPickBase(5),
    );
    material.onBindObservable.notifyObservers(second);
    expect([set.get("uPickBaseHi"), set.get("uPickBaseLo")]).toEqual(
      splitPickBase(70_000),
    );
    expect(set.get("uPickingEnabled")).toBe(1);
  });
});

describe("the picking pass background", () => {
  it("clears to no hit, not to the scene's opaque background", async () => {
    const scene = new Scene(new NullEngine());
    // Black and opaque, the viewer default: as a texel, id 255.
    scene.clearColor = new Color4(0, 0, 0, 1);
    await new Picker(() => [], scene).pick(1, 1);
    const texture = scene.textures.find((t) => t.name === "pickingTexture");
    const clear = (texture as { clearColor?: Color4 } | undefined)?.clearColor;
    expect(clear).toBeDefined();
    const texel = [clear?.r, clear?.g, clear?.b, clear?.a].map((v) =>
      Math.round((v ?? 1) * 255),
    );
    expect(decodePickId(texel)).toBeNull();
  });
});
