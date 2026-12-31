import { NullEngine, Scene } from "@babylonjs/core";
import { Box, Cell, type Frame, type Pbc } from "@molcrafts/molvis-core/molrs";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  rstest,
} from "@rstest/core";
import type { MolvisApp } from "../../src/app";
import { Artist } from "../../src/artist";
import { MATERIAL_PRESETS } from "../../src/artist/material";
import { CLOUD_MESH_NAME } from "../../src/artist/surface/volume_cloud_renderer";
import { readFrames } from "../../src/io/reader";
import { IsosurfaceModifier } from "../../src/pipeline/isosurface";
import { createDefaultContext } from "../../src/pipeline/types";
import { VolumeCloudModifier } from "../../src/pipeline/volume_cloud";
import { SceneIndex } from "../../src/scene_index";
import { SelectionManager } from "../../src/selection_manager";
import { DEFAULT_SETTING } from "../../src/settings";
import { logger } from "../../src/utils/logger";

// A single peak at the lattice origin makes each image one identifiable point.
const CHGCAR = `Carbon
1.0
4 0 0
1 6 0
2 1 8
C
1
Direct
0 0 0

2 2 2
8 0 0 0 0 0 0 0
`;

describe("VolumeCloudModifier", () => {
  let frame: Frame;
  let scene: Scene;
  let app: MolvisApp;
  let cloud: VolumeCloudModifier;

  beforeEach(() => {
    [frame] = readFrames(CHGCAR, "CHGCAR");
    scene = new Scene(new NullEngine());
    const sceneIndex = new SceneIndex();
    app = {
      world: {
        scene,
        sceneIndex,
        selectionManager: new SelectionManager(sceneIndex),
      },
      events: { on() {}, off() {} },
      config: { useRightHandedSystem: true },
      styleManager: { getMaterial: () => MATERIAL_PRESETS.matte },
      settings: {
        getEffects: () => DEFAULT_SETTING.effects,
        getLighting: () => DEFAULT_SETTING.lighting,
      },
    } as unknown as MolvisApp;
    Object.assign(app, { artist: new Artist({ app }) });
    cloud = new VolumeCloudModifier();
  });

  afterEach(() => {
    app.artist.dispose();
    scene.getEngine().dispose();
    frame.free();
  });

  function draw(showPbcImages: boolean) {
    cloud.setStyle({ showPbcImages });
    cloud.apply(frame, createDefaultContext(frame, app));
    return scene.getMeshByName(`${CLOUD_MESH_NAME}#${cloud.id}`);
  }

  function setBox(pbc: Pbc) {
    frame.box = new Box(
      Cell.matrix(new Float64Array([4, 1, 2, 0, 6, 1, 0, 0, 8])),
      new Float64Array([1, 2, 3]),
      pbc,
    );
  }

  it("draws the nine triclinic slab images and leaves its isosurface open", () => {
    setBox([true, true, false]);
    expect(draw(true)?.getVerticesData("position")).toEqual(
      new Float32Array([
        // -a, then the primary row, then +a. Each spans -b to +b.
        -4, -4, 3, -3, 2, 3, -2, 8, 3, 0, -4, 3, 1, 2, 3, 2, 8, 3, 4, -4, 3, 5,
        2, 3, 6, 8, 3,
      ]),
    );
    expect(draw(false)?.getTotalVertices()).toBe(1);

    const ctx = createDefaultContext(frame, app);
    const iso = new IsosurfaceModifier();
    iso.apply(frame, ctx);
    // One corner cuts one triangle. Wrapping would cut eight.
    expect(ctx.surfaces.get(iso.id)?.[0].mesh.indices).toHaveLength(3);
  });

  it("repeats a wire only along its periodic vector", () => {
    setBox([true, false, false]);
    expect(draw(true)?.getTotalVertices()).toBe(3);
    expect(draw(false)?.getTotalVertices()).toBe(1);
    setBox([false, false, true]);
    expect(draw(true)?.getVerticesData("position")).toEqual(
      new Float32Array([-1, 1, -5, 1, 2, 3, 3, 3, 11]),
    );
  });

  it("includes every neighbor for bulk and none for a finite box", () => {
    expect(draw(true)?.getTotalVertices()).toBe(27);
    expect(draw(false)?.getTotalVertices()).toBe(1);
    setBox([false, false, false]);
    expect(draw(true)?.getTotalVertices()).toBe(1);
    expect(draw(false)?.getTotalVertices()).toBe(1);
  });

  it("uses only finite samples for the threshold, points and colors", () => {
    const grid = frame.get("grid");
    grid.set(
      grid.keys()[0],
      new Float64Array([NaN, Infinity, -Infinity, -8, 4, 3, 1, 0]),
    );
    cloud.setStyle({ threshold: 0.5 });
    const mesh = draw(false);
    expect(mesh?.getTotalVertices()).toBe(2);
    expect(mesh?.getVerticesData("color")?.every(Number.isFinite)).toBe(true);
  });

  it("clears a previous cloud and warns when no finite nonzero sample remains", () => {
    expect(draw(false)).toBeTruthy();
    const grid = frame.get("grid");
    grid.set(
      grid.keys()[0],
      new Float64Array([NaN, Infinity, -Infinity, 0, 0, 0, 0, 0]),
    );
    const warn = rstest.spyOn(logger, "warn");
    try {
      expect(draw(true)).toBeNull();
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/no finite nonzero/i),
      );
    } finally {
      warn.mockRestore();
    }
  });
});
