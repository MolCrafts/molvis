import { Observable, type Scene } from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import {
  resolveSnapshotOptions,
  waitForSceneReady,
} from "../../src/commands/snapshot";

/** A scene whose readiness the test controls; `ready` may never settle. */
function fakeScene(ready: () => Promise<void>) {
  const scene = {
    isDisposed: false,
    whenReadyAsync: ready,
    onDisposeObservable: new Observable<Scene>(),
    dispose() {
      scene.isDisposed = true;
      scene.onDisposeObservable.notifyObservers(scene as unknown as Scene);
    },
  };
  return scene;
}

const never = () => new Promise<void>(() => {});

describe("resolveSnapshotOptions", () => {
  it("defaults to the canvas as shown", () => {
    expect(resolveSnapshotOptions({})).toEqual({
      scale: 1,
      transparent: false,
      axes: true,
      cropMargin: null,
    });
  });

  it("makes a cropped capture transparent", () => {
    expect(resolveSnapshotOptions({ axes: false, cropMargin: 4 })).toEqual({
      scale: 1,
      transparent: true,
      axes: false,
      cropMargin: 4,
    });
  });

  it("refuses what cannot be captured", () => {
    expect(() => resolveSnapshotOptions({ scale: 2 })).toThrow(/axes/);
    expect(() => resolveSnapshotOptions({ transparent: true })).toThrow(/axes/);
    expect(() =>
      resolveSnapshotOptions({
        axes: false,
        cropMargin: 4,
        transparent: false,
      }),
    ).toThrow(/transparent/);
    expect(() => resolveSnapshotOptions({ scale: 0, axes: false })).toThrow();
    expect(() =>
      resolveSnapshotOptions({ axes: false, cropMargin: -1 }),
    ).toThrow();
    expect(() => resolveSnapshotOptions({ axes: "no" })).toThrow();
  });
});

describe("waitForSceneReady", () => {
  it("resolves once the scene is ready", async () => {
    await expect(
      waitForSceneReady(fakeScene(() => Promise.resolve())),
    ).resolves.toBeUndefined();
  });

  it("captures anyway when the scene never becomes ready", async () => {
    // A material that never compiles must not hang a snapshot or a video.
    await expect(waitForSceneReady(fakeScene(never), 20)).resolves.toBe(
      undefined,
    );
  });

  it("rejects when the scene is disposed while waiting", async () => {
    const scene = fakeScene(never);
    const waiting = waitForSceneReady(scene, 60_000);
    scene.dispose();
    await expect(waiting).rejects.toThrow(/disposed/);
    expect(scene.onDisposeObservable.hasObservers()).toBe(false);
  });

  it("rejects at once for a scene already disposed", async () => {
    const scene = fakeScene(never);
    scene.dispose();
    await expect(waitForSceneReady(scene, 60_000)).rejects.toThrow(/disposed/);
  });
});
