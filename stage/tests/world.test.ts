import { NullEngine, NullEngineOptions } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, it } from "@rstest/core";
import type { MolvisApp } from "../src/app";
import {
  readCameraPose,
  setCameraPose,
  setCameraProjection,
} from "../src/camera/control";
import { EventEmitter, type MolvisEventMap } from "../src/events";
import { World } from "../src/world";

describe("World orthographic resize", () => {
  let engine: NullEngine;
  let world: World;
  let app: MolvisApp;
  let size: NullEngineOptions;
  let display: { width: number; height: number } | undefined;

  beforeEach(() => {
    size = new NullEngineOptions();
    size.renderWidth = 800;
    size.renderHeight = 600;
    display = undefined;
    // NullEngine lets us supply layout measurements independently of the buffer.
    class Surface extends EventTarget {
      width = size.renderWidth;
      height = size.renderHeight;
      get clientWidth() {
        return display?.width ?? size.renderWidth;
      }
      get clientHeight() {
        return display?.height ?? size.renderHeight;
      }
      getBoundingClientRect() {
        return { width: this.clientWidth, height: this.clientHeight };
      }
    }
    size.renderingCanvas = new Surface() as unknown as HTMLCanvasElement;
    engine = new NullEngine(size);
    app = {
      config: { interactive: false, decorations: false },
      events: new EventEmitter<MolvisEventMap>(),
      overlayManager: { updateScreenPositions() {} },
      get world() {
        return world;
      },
    } as unknown as MolvisApp;
    world = new World(engine.getRenderingCanvas()!, engine, app);
    setCameraPose(world.camera, { target: [1, 2, 3], radius: 10 });
    setCameraProjection(app, "orthographic");
  });

  afterEach(() => {
    world.dispose();
    engine.dispose();
  });

  function bounds() {
    const { orthoLeft, orthoRight, orthoBottom, orthoTop } = world.camera;
    return [orthoLeft, orthoRight, orthoBottom, orthoTop];
  }

  it("keeps the vertical span and pose, then zooms at the new aspect ratio", () => {
    const { camera } = world;
    const pose = readCameraPose(camera);
    const top = camera.orthoTop!;
    expect(camera.orthoRight).toBeCloseTo((top * 4) / 3);

    size.renderWidth = 1200;
    world.resize();
    expect(bounds()).toEqual([-2 * top, 2 * top, -top, top]);
    expect(readCameraPose(camera)).toEqual(pose);

    camera.radius /= 2;
    world.renderOnce();
    expect(bounds()).toEqual([-top, top, -top / 2, top / 2]);
  });

  it("applies a pending zoom exactly once during the resize render", () => {
    const { camera } = world;
    const top = camera.orthoTop!;
    camera.radius /= 2;
    size.renderWidth = 300;
    world.resize();
    expect(bounds()).toEqual([-top / 4, top / 4, -top / 2, top / 2]);
  });

  it("retains the last bounds while hidden and catches up when visible", () => {
    const initial = bounds();
    const top = world.camera.orthoTop!;
    size.renderWidth = 0;
    world.resize();
    expect(bounds()).toEqual(initial);

    size.renderWidth = 900;
    size.renderHeight = 0;
    world.camera.radius /= 2;
    world.resize();
    expect(bounds()).toEqual(initial);
    setCameraProjection(app, "orthographic");
    expect(bounds()).toEqual(initial);

    size.renderHeight = 900;
    world.resize();
    expect(bounds()).toEqual([-top / 2, top / 2, -top / 2, top / 2]);
  });

  it.each([
    { width: 0, height: 900 },
    { width: 1200, height: 0 },
    { width: 0, height: 0 },
  ])("keeps bounds at displayed size $width×$height", (layout) => {
    const initial = bounds();
    const top = world.camera.orthoTop!;
    display = layout;
    // Babylon retains the previous buffer dimension for each zero CSS axis.
    size.renderWidth = layout.width || 800;
    size.renderHeight = layout.height || 600;
    world.resize();
    const afterResize = bounds();
    world.camera.radius /= 2;
    world.renderOnce();
    const afterZoom = bounds();
    setCameraProjection(app, "orthographic");
    const afterProjection = bounds();

    display = { width: 1200, height: 600 };
    size.renderWidth = display.width;
    size.renderHeight = display.height;
    world.resize();
    expect(bounds()).toEqual([-top, top, -top / 2, top / 2]);
    expect([afterResize, afterZoom, afterProjection]).toEqual([
      initial,
      initial,
      initial,
    ]);
  });

  it.each([30, 90])(
    "keeps the displayed span after setting a %i° FOV",
    (fov) => {
      world.viewportSettings.setFieldOfViewDegrees(fov);
      world.renderOnce();
      const top = world.camera.orthoTop!;
      size.renderWidth = 1200;
      world.resize();
      expect(bounds()).toEqual([-2 * top, 2 * top, -top, top]);

      world.camera.radius /= 2;
      world.renderOnce();
      expect(bounds()).toEqual([-top, top, -top / 2, top / 2]);
    },
  );

  it("leaves perspective bounds unset through a resize and zoom", () => {
    setCameraProjection(app, "perspective");
    size.renderWidth = 1200;
    world.camera.radius *= 2;
    world.resize();
    expect(bounds()).toEqual([null, null, null, null]);
  });
});
