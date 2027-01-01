import {
  ArcRotateCamera,
  type Camera,
  NullEngine,
  Scene,
  UniversalCamera,
  Vector3,
} from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import { CameraAnimator } from "../../src/camera/animator";
import { TurntableTrack } from "../../src/camera/track";

/**
 * Lifecycle + view-preservation tests for CameraAnimator. The animator drives
 * its OWN UniversalCamera and never mutates the user's interactive
 * ArcRotateCamera; play/stop register/unregister exactly one render observer;
 * renderFrames is counter-driven and restores the main camera even on error.
 */

interface Harness {
  scene: Scene;
  mainCamera: ArcRotateCamera;
  animator: CameraAnimator;
  renderOnceCalls: { n: number };
  dispose(): void;
}

const VIEWPORT = { fieldOfView: 0.8, nearClipPlane: 0.1, farClipPlane: 1000 };

function makeHarness(): Harness {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const mainCamera = new ArcRotateCamera(
    "main",
    Math.PI / 4,
    Math.PI / 3,
    10,
    Vector3.Zero(),
    scene,
  );
  scene.activeCamera = mainCamera;
  const renderOnceCalls = { n: 0 };
  const animator = new CameraAnimator({
    scene,
    mainCamera,
    viewport: VIEWPORT,
    renderOnce: () => {
      renderOnceCalls.n += 1;
      scene.onBeforeRenderObservable.notifyObservers(scene);
    },
    getBounds: () => ({
      min: { x: -5, y: -5, z: -5 },
      max: { x: 5, y: 5, z: 5 },
    }),
    getAspectRatio: (_cam: Camera) => 1.0,
  });
  return {
    scene,
    mainCamera,
    animator,
    renderOnceCalls,
    dispose: () => {
      animator.dispose();
      scene.dispose();
      engine.dispose();
    },
  };
}

function makeTrack(): TurntableTrack {
  return new TurntableTrack({
    center: [0, 0, 0],
    radius: 10,
    duration: 4,
    revolutions: 1,
  });
}

describe("CameraAnimator construction (ac-013)", () => {
  it("animCamera takes its fov/minZ/maxZ from the viewport config", () => {
    const h = makeHarness();
    expect(h.animator.animCamera).toBeInstanceOf(UniversalCamera);
    expect(h.animator.animCamera.fov).toBeCloseTo(VIEWPORT.fieldOfView, 6);
    expect(h.animator.animCamera.minZ).toBeCloseTo(VIEWPORT.nearClipPlane, 6);
    expect(h.animator.animCamera.maxZ).toBeCloseTo(VIEWPORT.farClipPlane, 6);
    h.dispose();
  });
});

describe("CameraAnimator owns its own light (ac-011)", () => {
  it("creates a DirectionalLight parented to animCamera with the main rig's values", () => {
    const h = makeHarness();
    const light = h.scene.getLightByName("animDirLight");
    expect(light).not.toBeNull();
    expect(light?.parent).toBe(h.animator.animCamera);
    expect(light?.intensity).toBeCloseTo(0.48, 6);
    expect(light?.specular.r).toBeCloseTo(0.6, 6);
    expect(light?.specular.g).toBeCloseTo(0.6, 6);
    expect(light?.specular.b).toBeCloseTo(0.6, 6);
    h.dispose();
  });
});

describe("seek does not mutate the main ArcRotateCamera (ac-006)", () => {
  it("leaves alpha/beta/radius untouched", () => {
    const h = makeHarness();
    h.animator.play(makeTrack());
    const a = h.mainCamera.alpha;
    const b = h.mainCamera.beta;
    const r = h.mainCamera.radius;
    h.animator.seek(0.5);
    expect(h.mainCamera.alpha).toBeCloseTo(a, 6);
    expect(h.mainCamera.beta).toBeCloseTo(b, 6);
    expect(h.mainCamera.radius).toBeCloseTo(r, 6);
    h.dispose();
  });
});

describe("play/stop observer lifecycle (ac-007, ac-008)", () => {
  it.each([
    { duration: 1.1, ticks: 43, loop: true, expected: 39 / 44 },
    { duration: 1.1, ticks: 44, loop: true, expected: 0 },
    { duration: 1.1, ticks: 45, loop: true, expected: 5 / 44 },
    { duration: 1.1, ticks: 44, loop: false, expected: 1 },
    // Just before the fifth lap ends, the phase must still approach one.
    { duration: 0.10000000001, ticks: 4, loop: true, expected: 0.9999999995 },
    { duration: 0.1, ticks: 4, loop: true, expected: 0 },
    { duration: 1, ticks: 8, loop: true, expected: 0 },
  ])(
    "samples the correct preview phase after $ticks ticks of 125 ms (duration=$duration, loop=$loop)",
    ({ duration, ticks, loop, expected }) => {
      const h = makeHarness();
      h.scene.getEngine().getDeltaTime = () => 125;
      const track = makeTrack();
      let phase = NaN;
      h.animator.play({
        duration,
        loop,
        sample(t) {
          phase = t;
          return track.sample(t);
        },
      });
      // 44 ticks span exactly five 1100 ms laps. An open path must
      // restart at its first pose on this tick, not show its last pose.
      for (let i = 0; i < ticks; i++) {
        h.scene.onBeforeRenderObservable.notifyObservers(h.scene);
      }
      h.dispose();
      expect(Math.abs(phase - expected)).toBeLessThanOrEqual(1e-12);
    },
  );

  it("keeps very short preview cycles normalized and a rejected replacement inactive", () => {
    const h = makeHarness();
    h.scene.getEngine().getDeltaTime = () => 500;
    const track = makeTrack();
    const times: number[] = [];
    h.animator.play({
      duration: Number.MIN_VALUE,
      loop: true,
      sample(t) {
        times.push(t);
        return track.sample(t);
      },
    });
    expect(() =>
      h.animator.play({
        duration: 0,
        loop: true,
        sample: () => track.sample(0),
      }),
    ).toThrow(/duration/);
    h.scene.onBeforeRenderObservable.notifyObservers(h.scene);
    expect(times).toEqual([0, 0]);
    h.dispose();
  });

  it("rejects invalid custom tracks before sampling or restarting a stopped preview", () => {
    const h = makeHarness();
    const track = makeTrack();
    h.animator.play(track);
    h.animator.stop();
    const sampled: number[] = [];
    for (const duration of [0, -1, NaN, Infinity, -Infinity]) {
      expect(() =>
        h.animator.play({
          duration,
          loop: true,
          sample(t) {
            sampled.push(t);
            return track.sample(t);
          },
        }),
      ).toThrow(/duration/);
    }
    h.scene.onBeforeRenderObservable.notifyObservers(h.scene);
    expect(sampled).toEqual([]);
    expect(h.animator.isPlaying).toBe(false);
    expect(h.scene.activeCamera).toBe(h.mainCamera);
    expect(h.scene.getLightByName("animDirLight")?.isEnabled()).toBe(false);
    h.dispose();
  });

  it("play twice registers exactly one observer; stop makes it inert", () => {
    const h = makeHarness();
    const obs = h.scene.onBeforeRenderObservable;
    const baseline = obs.observers.length;

    // Spy on seek so we can detect whether the render-loop callback fires.
    let seekCalls = 0;
    const orig = h.animator.seek.bind(h.animator);
    h.animator.seek = (t: number) => {
      seekCalls += 1;
      orig(t);
    };

    h.animator.play(makeTrack());
    h.animator.play(makeTrack());
    // Double-add guard: a second play() must not register a second observer.
    expect(obs.observers.length - baseline).toBe(1);
    expect(h.animator.isPlaying).toBe(true);

    // A render tick drives the active observer → seek fires.
    seekCalls = 0;
    obs.notifyObservers(h.scene);
    expect(seekCalls).toBeGreaterThan(0);

    h.animator.stop();
    expect(h.animator.isPlaying).toBe(false);

    // After stop the observer is removed: a further tick must NOT advance it.
    // (Babylon's `.observers` array length is an unreliable metric here — it
    // does not shrink — so we verify removal behaviorally.)
    seekCalls = 0;
    obs.notifyObservers(h.scene);
    expect(seekCalls).toBe(0);
    h.dispose();
  });

  it("stop restores scene.activeCamera to the main camera", () => {
    const h = makeHarness();
    h.animator.play(makeTrack());
    expect(h.scene.activeCamera).toBe(h.animator.animCamera);
    h.animator.stop();
    expect(h.scene.activeCamera).toBe(h.mainCamera);
    h.dispose();
  });
});

describe("renderFrames is counter-driven (ac-010, ac-012)", () => {
  it("rejects invalid schedules before switching cameras, rendering or capturing", async () => {
    const h = makeHarness();
    let switches = 0;
    h.scene.onActiveCameraChanged.add(() => {
      switches++;
    });
    const light = h.scene.getLightByName("animDirLight");
    light?.onEnabledStateChangedObservable.add(() => {
      switches++;
    });
    let captures = 0;
    const capture = async () => {
      captures++;
      throw new Error("unexpected capture");
    };
    for (const value of [0, -1, NaN, Infinity, -Infinity]) {
      await expect(
        h.animator.renderFrames({ duration: value, fps: 1 }, capture),
      ).rejects.toThrow(/duration/);
      await expect(
        h.animator.renderFrames({ duration: 1, fps: value }, capture),
      ).rejects.toThrow(/fps/);
    }
    for (const duration of [
      2 ** 31,
      Number.MAX_SAFE_INTEGER,
      Number.MAX_VALUE,
    ]) {
      await expect(
        h.animator.renderFrames({ duration, fps: 2 }, capture),
      ).rejects.toThrow(/frame count/i);
    }
    await expect(
      h.animator.renderFrames(
        { duration: 1, fps: 2, revolutions: Infinity },
        capture,
      ),
    ).rejects.toThrow(/revolutions/);
    expect(() =>
      h.animator.buildTurntable({ duration: 1, polarAngle: NaN }),
    ).toThrow(/polarAngle/);
    expect(switches).toBe(0);
    expect(h.scene.getLightByName("animDirLight")?.isEnabled()).toBe(false);
    expect(h.renderOnceCalls.n).toBe(0);
    expect(captures).toBe(0);
    h.dispose();
  });

  it("takes over from preview and rounds fractional counts with a one-frame minimum", async () => {
    const h = makeHarness();
    h.animator.play(makeTrack());
    const times: number[] = [];
    const seek = h.animator.seek.bind(h.animator);
    h.animator.seek = (t) => {
      times.push(t);
      seek(t);
    };
    for (const [duration, fps, count] of [
      [1, 2.5, 3],
      [0.6, 4, 2],
      [0.01, 10, 1],
    ]) {
      times.length = 0;
      const frames = await h.animator.renderFrames(
        { duration, fps, revolutions: -0.5 },
        async () => "frame",
      );
      expect(frames).toHaveLength(count);
      expect(times).toHaveLength(count);
      for (let i = 0; i < count; i++) {
        expect(Math.abs(times[i] - i / count)).toBeLessThanOrEqual(1e-12);
      }
    }
    expect(h.animator.isPlaying).toBe(false);
    h.dispose();
  });

  it("seeks i/total per frame, renders once per frame, returns total dataURLs", async () => {
    const h = makeHarness();
    const seekCalls: number[] = [];
    const orig = h.animator.seek.bind(h.animator);
    h.animator.seek = (t: number) => {
      seekCalls.push(t);
      orig(t);
    };
    const frames = await h.animator.renderFrames(
      { duration: 1, fps: 10, revolutions: 1 },
      async () => "data:image/png;base64,xxx",
    );
    expect(frames.length).toBe(10);
    // seek called once per frame with i/total
    const fromRender = seekCalls.slice(-10);
    expect(fromRender).toEqual([
      0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9,
    ]);
    expect(h.renderOnceCalls.n).toBe(10);
    h.dispose();
  });
});

describe("renderFrames restores the main camera (ac-009)", () => {
  it("restores activeCamera after normal completion", async () => {
    const h = makeHarness();
    await h.animator.renderFrames(
      { duration: 0.5, fps: 4 },
      async () => "data:image/png;base64,xxx",
    );
    expect(h.scene.activeCamera).toBe(h.mainCamera);
    h.dispose();
  });

  it("restores activeCamera even when a frame capture throws", async () => {
    const h = makeHarness();
    const light = h.scene.getLightByName("animDirLight");
    h.animator.play(makeTrack());
    await expect(
      h.animator.renderFrames({ duration: 0.5, fps: 4 }, async () => {
        expect(light?.isEnabled()).toBe(true);
        throw new Error("capture boom");
      }),
    ).rejects.toThrow(/boom/);
    expect(h.scene.activeCamera).toBe(h.mainCamera);
    expect(light?.isEnabled()).toBe(false);
    expect(h.animator.isPlaying).toBe(false);
    h.dispose();
  });
});
