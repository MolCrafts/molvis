import { ArcRotateCamera, NullEngine, Scene, Vector3 } from "@babylonjs/core";
import { afterEach, beforeEach, describe, expect, it } from "@rstest/core";
import type { MolvisApp } from "../../src/app";
import {
  lookAtCamera,
  readCameraPose,
  setCameraPose,
} from "../../src/camera/control";
import { RPCRouter } from "../../src/transport/rpc/router";

const position = [5, 8, 11];
const target = [2, 2, 2];
const up = [0, 1, 0];

describe("camera pose control", () => {
  let engine: NullEngine;
  let camera: ArcRotateCamera;

  beforeEach(() => {
    engine = new NullEngine();
    camera = new ArcRotateCamera(
      "cam",
      0.4,
      1,
      20,
      Vector3.Zero(),
      new Scene(engine),
    );
    camera.upVector = new Vector3(0, 0, 1);
    camera.getViewMatrix(true);
  });

  afterEach(() => engine.dispose());

  it.each([1, -1, 2, -2])(
    "rejects collinear up scaled by %d even when normalization rounds differently",
    (scale) => {
      const position = [63, 65, 77];
      const target = [0, 0, 0];
      const up = position.map((value) => value * scale);
      const before = readCameraPose(camera);
      expect(() => lookAtCamera(camera, { position, target, up })).toThrow(
        "up",
      );
      expect(readCameraPose(camera)).toEqual(before);
    },
  );

  it.each([1, -1, 2, -2, 3, -3, 5, -5, 10, -10, 11, -11, 1e6, -1e6])(
    "rejects a view along Babylon's inherited up scaled by %d",
    (scale) => {
      const up = [63, 65, 77];
      camera.upVector = Vector3.FromArray(up);
      const inherited = readCameraPose(camera).up;
      const target = [0, 0, 0];
      const before = lookAtCamera(camera, {
        position: [63 * scale, 65 * scale, 78 * scale],
        target,
      });
      expect(before.up).toEqual(inherited);
      expect(Object.values(before).flat().every(Number.isFinite)).toBe(true);

      for (const direction of [inherited, up]) {
        const position = direction.map((value) => value * scale);
        expect(() => lookAtCamera(camera, { position, target })).toThrow("up");
        expect(readCameraPose(camera)).toEqual(before);
      }
    },
  );

  it.each([1, -1])(
    "rejects a view along the inherited up direction with sign %d",
    (sign) => {
      const target = [0, 0, 0];
      const up = [18, 19, 22];
      const before = lookAtCamera(camera, { position: [1, 0, 0], target, up });
      const position = up.map((value) => sign * value);
      expect(() => lookAtCamera(camera, { position, target })).toThrow("up");
      expect(readCameraPose(camera)).toEqual(before);
      const nearby = lookAtCamera(camera, {
        position: [18 * sign, 19 * sign, 23 * sign],
        target,
      });
      expect(nearby.up).toEqual(before.up);
      expect(Object.values(nearby).flat().every(Number.isFinite)).toBe(true);
    },
  );

  it.each([
    { position: [63, 65, 77], up: [63, 65, 77.01] },
    { position: [63, 65, 77], up: [-63, -65, -77.01] },
    { position: [1e-160, 0, 0], up },
    { position: [1e-200, 0, 0], up },
    { position: [1e160, 0, 0], up },
    { position: [1e-155, 2e-154, 0], up },
    { position: [-1e-155, 0, 2e-154], up: [0, 0, 1] },
    { position: [1e-153, 2e-154, 0], up },
  ])(
    "returns a finite pose for $position with noncollinear $up",
    ({ position, up }) => {
      const target = [0, 0, 0];
      const pose = lookAtCamera(camera, { position, target, up });
      expect(Object.values(pose).flat().every(Number.isFinite)).toBe(true);
      expect(
        Vector3.FromArray(pose.position).equalsWithEpsilon(
          Vector3.FromArray(position),
          1e-6,
        ),
      ).toBe(true);
      expect(
        Vector3.FromArray(pose.target).equalsWithEpsilon(Vector3.Zero(), 1e-6),
      ).toBe(true);
    },
  );

  it.each([1, -1])(
    "replaces a complete spherical pose across distant targets with sign %d",
    (sign) => {
      const orbit = { alpha: 0, beta: 1, radius: 1e307 };
      setCameraPose(camera, { ...orbit, target: [sign * 1e308, 0, 0] });
      const target = [-sign * 1e308, 0, 0];
      const next = setCameraPose(camera, { ...orbit, target });
      expect(next).toMatchObject({ ...orbit, target });
      expect(next.position.every(Number.isFinite)).toBe(true);
      expect(next.position[0]).toBeGreaterThan(target[0]);
    },
  );

  it.each([1e-200, 1e-160, 1e160])(
    "preserves world coordinates when retargeting at radius %d",
    (radius) => {
      const position = [radius, 2, 3];
      const pose = lookAtCamera(camera, { position, target: [0, 2, 3], up });
      expect(pose.radius).toBe(radius);
      expect(pose.position).toEqual(position);
      expect(pose.target).toEqual([0, 2, 3]);

      const target = [-radius, 2, 3];
      const next = setCameraPose(camera, { target });
      expect(Object.values(next).flat().every(Number.isFinite)).toBe(true);
      expect(next.radius).toBe(2 * radius);
      expect(next.position).toEqual(position);
      expect(next.target).toEqual(target);
    },
  );

  it.each([
    { field: "position", change: { position: target } },
    { field: "position", change: { position: [1, 2, Infinity] } },
    { field: "target", change: { target: [1, NaN, 3] } },
    { field: "up", change: { up: [-Infinity, 1, 1] } },
    { field: "position", change: { position: [1, 2, 3, 4] } },
    { field: "target", change: { target: [1, 2] } },
    { field: "up", change: { up: [1, 2] } },
    { field: "up", change: { up: [0, 0, 0] } },
    { field: "up", change: { up: [1, 2, 3] } },
    { field: "up", change: { up: [-2, -4, -6] } },
    { field: "up", change: { position: [2, 2, 8], up: undefined } },
  ])(
    "rejects invalid look-at $field in $change without moving the camera",
    ({ field, change }) => {
      const before = readCameraPose(camera);
      expect(() =>
        lookAtCamera(camera, { position, target, up, ...change }),
      ).toThrow(field);
      expect(readCameraPose(camera)).toEqual(before);
    },
  );

  it.each([
    { field: "target", change: { target: [0, Infinity, 1] } },
    { field: "target", change: { target: [0, 1, 2, 3] } },
    { field: "radius", change: { radius: 0 } },
    { field: "radius", change: { radius: -1 } },
    { field: "radius", change: { radius: NaN } },
  ])(
    "rejects invalid $field in $change before applying any pose fields",
    ({ field, change }) => {
      const before = readCameraPose(camera);
      expect(() =>
        setCameraPose(camera, { target, alpha: 2, ...change }),
      ).toThrow(field);
      expect(readCameraPose(camera)).toEqual(before);
    },
  );

  it.each([Number.MIN_VALUE, Number.MAX_VALUE])(
    "accepts a nonzero up vector scaled by %d",
    (scale) => {
      const pose = lookAtCamera(camera, {
        position,
        target,
        up: [0, scale, 0],
      });
      expect(pose.up).toEqual(up);
      expect(Object.values(pose).flat().every(Number.isFinite)).toBe(true);
    },
  );

  it("returns a finite pose and keeps the previous up when omitted", () => {
    const pose = lookAtCamera(camera, { position, target, up: [0, 2, 0] });
    expect(Object.values(pose).flat().every(Number.isFinite)).toBe(true);
    expect(pose.position).toEqual(position);
    expect(pose.target).toEqual(target);
    expect(pose.up).toEqual(up);
    const next = lookAtCamera(camera, { position: target, target: position });
    expect(next.up).toEqual(up);
    camera.getViewMatrix(true);
    expect(
      camera.position.equalsWithEpsilon(Vector3.FromArray(target), 1e-6),
    ).toBe(true);
  });

  it("reports invalid RPC parameters without rendering or dropping bad fields", async () => {
    let renders = 0;
    const router = new RPCRouter({
      world: { camera, renderOnce: () => renders++ },
    } as unknown as MolvisApp);
    const request = (method: string, params: Record<string, unknown>) =>
      router.execute({ jsonrpc: "2.0", id: 1, method, params });
    const before = readCameraPose(camera);
    for (const badUp of [
      [1, 2],
      [1, 2, 3, 4],
      [0, null, 1],
      [1, 2, 3],
    ]) {
      const result = await request("camera.look_at", {
        position,
        target,
        up: badUp,
      });
      expect(result.content.error?.code).toBe(-32602);
      expect(result.content.error?.message).toMatch(/up/);
      expect(readCameraPose(camera)).toEqual(before);
    }
    const bad = await request("camera.set_pose", {
      target: [1, null, 3],
      radius: 8,
    });
    expect(bad.content.error?.message).toMatch(/target/);
    expect(readCameraPose(camera)).toEqual(before);
    expect(renders).toBe(0);
    const ok = await request("camera.look_at", { position, target, up });
    expect(ok.content.result).toEqual({ pose: readCameraPose(camera) });
    expect(renders).toBe(1);
  });
});
