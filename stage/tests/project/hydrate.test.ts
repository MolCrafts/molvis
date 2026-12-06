import { expect, it, rstest } from "@rstest/core";
import type { MolvisApp } from "../../src/app";
import { BALL_AND_STICK } from "../../src/artist/representation";
import { hydrateProject } from "../../src/project/hydrate";
import { NamedSelections } from "../../src/scene/named_selections";

rstest.mock("../../src/camera/control", () => ({
  setCameraPose: (camera: { saved?: unknown }, pose: unknown) => {
    camera.saved = pose;
  },
  setCameraProjection: () => {},
  isCameraProjection: (value: unknown) =>
    value === "perspective" || value === "orthographic",
}));

function document() {
  return {
    format: "molvis.project/v2",
    version: 2,
    createdAt: "2026-11-20T00:00:00Z",
    pipeline: [],
    view: {
      camera: {
        alpha: 0,
        beta: 1,
        radius: 10,
        target: [0, 0, 0],
        position: [0, 0, 10],
        up: [0, 1, 0],
      },
      representation: BALL_AND_STICK,
      showBox: false,
      coloring: { categoricalTheme: "ovito", bondColorMode: "theme" },
      materials: {
        atom: { shading: "lit", specular: 0.7, specularPower: 48 },
        bond: { shading: "flat", specular: 0, specularPower: 4 },
      },
      lighting: { lightDir: [0, 0, -1], ambient: 0.3, diffuse: 0.5 },
      effects: {
        outlineEnabled: true,
        atomOutline: 0.1,
        bondOutline: 0.2,
        ssao: false,
        dof: false,
      },
      background: "#12345680",
    },
  };
}

it("validates the entire appearance before touching the current scene", async () => {
  const zeroUp = document();
  zeroUp.view.camera.up = [0, 0, 0];
  await expect(hydrateProject({} as MolvisApp, zeroUp)).rejects.toThrow(
    /nonzero/,
  );
  const project = document();
  project.view.materials.atom.specular = -1;
  await expect(hydrateProject({} as MolvisApp, project)).rejects.toThrow(
    /non-negative/,
  );
  await expect(
    hydrateProject({} as MolvisApp, { ...document(), version: 99 }),
  ).rejects.toThrow(/unsupported format/);
});

async function hydrateInto(
  project: ReturnType<typeof document>,
  expectPalette: string,
  expectColors: Record<string, string>,
): Promise<number> {
  const state: Record<string, unknown> = {};
  const camera: {
    saved?: unknown;
    upVector?: { x: number; y: number; z: number };
  } = {};
  let draws = 0;
  const app = {
    primary: { selections: new NamedSelections() },
    system: { resetToEmpty() {} },
    modifierPipeline: { clear() {} },
    styleManager: {
      setRepresentation: (value: unknown) => {
        state.geometry = value;
      },
      setMaterial: (target: string, value: unknown) => {
        state[target] = value;
      },
      setCategoricalTheme: (value: unknown) => {
        state.theme = value;
      },
      setBondColorMode: (value: unknown) => {
        state.colorMode = value;
      },
      setShowBox: (value: unknown) => {
        state.box = value;
      },
      setElementPalette: (value: unknown) => {
        state.palette = value;
      },
      setElementColors: (value: unknown, replace: unknown) => {
        state.elementColors = { value, replace };
      },
    },
    settings: {
      setLighting: (value: unknown) => {
        state.lighting = value;
      },
      setEffects: (value: unknown) => {
        state.effects = value;
      },
    },
    setBackgroundColor: (value: unknown) => {
      state.background = value;
    },
    world: { camera, renderOnce() {} },
    events: { emit() {} },
    applyPipeline: async () => {
      draws++;
      expect(state.atom).toEqual(document().view.materials.atom);
      expect(state.geometry).toEqual(BALL_AND_STICK);
      expect(state.theme).toBe("ovito");
      expect(state.palette).toBe(expectPalette);
      expect(state.elementColors).toEqual({
        value: expectColors,
        replace: true,
      });
      expect(state.background).toBe("#12345680");
      expect(camera.saved).toEqual(document().view.camera);
      expect([
        camera.upVector?.x,
        camera.upVector?.y,
        camera.upVector?.z,
      ]).toEqual([0, 1, 0]);
    },
  } as unknown as MolvisApp;
  await hydrateProject(app, project);
  return draws;
}

it("installs restored style and camera before the final geometry build", async () => {
  // Saved before element colours were kept: back to the defaults.
  expect(await hydrateInto(document(), "ovito", {})).toBe(1);
});

it("restores the element palette and per-element colour overrides", async () => {
  const project = document();
  Object.assign(project.view.coloring, {
    elementPalette: "vesta",
    elementColors: { Zr: "#3B8FC4", la: "#e0b04a" },
  });
  expect(
    await hydrateInto(project, "vesta", { Zr: "#3b8fc4", La: "#e0b04a" }),
  ).toBe(1);
});
