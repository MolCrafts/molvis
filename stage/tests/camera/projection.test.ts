import { ArcRotateCamera, NullEngine, Scene, Vector3 } from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import type { MolvisApp } from "../../src/app";
import {
  type CameraProjection,
  getCameraProjection,
  setCameraProjection,
} from "../../src/camera/control";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { RPCRouter } from "../../src/transport/rpc/router";
import { ViewportSettings } from "../../src/viewport_settings";

function cameraApp() {
  const scene = new Scene(new NullEngine());
  const camera = new ArcRotateCamera("cam", 0, 1, 20, Vector3.Zero(), scene);
  const events = new EventEmitter<MolvisEventMap>();
  const seen: CameraProjection[] = [];
  events.on("projection-change", (p) => seen.push(p));
  const app = {
    events,
    world: {
      camera,
      scene,
      viewportSettings: new ViewportSettings(scene, camera),
      renderOnce() {},
    },
  } as unknown as MolvisApp;
  return { app, camera, seen };
}

describe("camera projection (VESTA View ⇒ Parallel)", () => {
  it("switches to orthographic keeping the view's size, and back", () => {
    const { app, camera, seen } = cameraApp();
    expect(getCameraProjection(app)).toBe("perspective");

    setCameraProjection(app, "orthographic");
    expect(getCameraProjection(app)).toBe("orthographic");
    const height = 2 * 20 * Math.tan(camera.fov / 2);
    expect(camera.orthoTop).toBeCloseTo(height / 2);
    expect(camera.orthoBottom).toBeCloseTo(-height / 2);

    setCameraProjection(app, "perspective");
    expect(getCameraProjection(app)).toBe("perspective");
    expect(camera.orthoTop).toBeNull();
    expect(seen).toEqual(["orthographic", "perspective"]);
  });

  it("is reachable over RPC and refuses an unknown projection", async () => {
    const { app } = cameraApp();
    const router = new RPCRouter(app);
    const request = (projection: unknown) => ({
      jsonrpc: "2.0" as const,
      id: 1,
      method: "camera.set_projection",
      params: { projection },
    });
    const ok = await router.execute(request("Orthographic"));
    expect(ok.content.error).toBeUndefined();
    expect((ok.content.result as { projection: string }).projection).toBe(
      "orthographic",
    );
    expect(getCameraProjection(app)).toBe("orthographic");

    const bad = await router.execute(request("fisheye"));
    expect(bad.content.error?.code).toBe(-32602);
    expect(getCameraProjection(app)).toBe("orthographic");
  });
});
