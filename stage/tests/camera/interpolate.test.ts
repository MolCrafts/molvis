import { Vector3 } from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import {
  catmullRomVec3,
  interpolatePose,
  lerpVec3,
  slerpVec3,
} from "../../src/camera/interpolate";
import type { CameraPose, Vec3 } from "../../src/camera/pose";
import { KeyframeTrack } from "../../src/camera/track";

describe("lerpVec3 / catmullRomVec3 / slerpVec3", () => {
  it("lerp midpoints", () => {
    expect(lerpVec3([0, 0, 0], [2, 4, 6], 0.5)).toEqual([1, 2, 3]);
  });

  it("catmull-rom at t=0 and t=1 returns segment endpoints", () => {
    const p0: [number, number, number] = [0, 0, 0];
    const p1: [number, number, number] = [1, 0, 0];
    const p2: [number, number, number] = [2, 0, 0];
    const p3: [number, number, number] = [3, 0, 0];
    expect(catmullRomVec3(p0, p1, p2, p3, 0)[0]).toBeCloseTo(1, 6);
    expect(catmullRomVec3(p0, p1, p2, p3, 1)[0]).toBeCloseTo(2, 6);
  });

  it("slerp preserves unit length for orthogonal axes", () => {
    const out = slerpVec3([1, 0, 0], [0, 1, 0], 0.5);
    expect(Math.hypot(out[0], out[1], out[2])).toBeCloseTo(1, 6);
  });
});

describe("KeyframeTrack", () => {
  const poseA: CameraPose = {
    position: [0, 0, 10],
    target: [0, 0, 0],
    up: [0, 0, 1],
  };
  const poseB: CameraPose = {
    position: [10, 0, 10],
    target: [0, 0, 0],
    up: [0, 0, 1],
  };
  const poseC: CameraPose = {
    position: [10, 10, 10],
    target: [0, 0, 0],
    up: [0, 0, 1],
  };

  it("samples endpoints exactly", () => {
    const track = new KeyframeTrack({
      duration: 4,
      keyframes: [
        { t: 0, pose: poseA },
        { t: 1, pose: poseB },
      ],
    });
    expect(track.sample(0).position[0]).toBeCloseTo(0, 6);
    expect(track.sample(1).position[0]).toBeCloseTo(10, 6);
  });

  it("interpolates between keys", () => {
    const track = new KeyframeTrack({
      duration: 4,
      keyframes: [
        { t: 0, pose: poseA },
        { t: 0.5, pose: poseB },
        { t: 1, pose: poseC },
      ],
    });
    const mid = track.sample(0.25);
    expect(mid.position[0]).toBeGreaterThan(0);
    expect(mid.position[0]).toBeLessThan(10);
  });

  it("rejects fewer than two keys", () => {
    expect(
      () =>
        new KeyframeTrack({
          duration: 1,
          keyframes: [{ t: 0, pose: poseA }],
        }),
    ).toThrow(/two keyframes/);
  });
});

describe("slerpVec3 half-turns", () => {
  it("turns steadily between opposite unit vectors, including at the midpoint", () => {
    const a: Vec3 = [0, 0, 1];
    const b: Vec3 = [0, 0, -1];
    let prev = a;
    for (let i = 0; i <= 10; i++) {
      const v = slerpVec3(a, b, i / 10);
      expect(Math.hypot(...v)).toBeCloseTo(1, 12);
      expect(v[2]).toBeCloseTo(Math.cos((Math.PI * i) / 10), 12);
      if (i > 0) {
        const dot = v[0] * prev[0] + v[1] * prev[1] + v[2] * prev[2];
        expect(Math.acos(dot)).toBeCloseTo(Math.PI / 10, 12);
      }
      prev = v;
    }
  });

  it("follows the specified arc even very close to a half-turn", () => {
    const mid = slerpVec3([1, 0, 0], [-1, 0, -1e-9], 0.5);
    expect(mid[2]).toBeCloseTo(-1, 12);
    expect(mid[0]).toBeCloseTo(5e-10, 12);
  });
});

describe("interpolatePose", () => {
  const front: CameraPose = {
    position: [10, 0, 0],
    target: [0, 0, 0],
    up: [0, 0, 1],
  };
  const back: CameraPose = { ...front, position: [-10, 0, 0] };

  it("keeps opposite up vectors clear of the view axis during a half-turn", () => {
    const inverted: CameraPose = { ...back, up: [0, 0, -1] };
    for (let i = 0; i <= 10; i++) {
      const { position, up } = interpolatePose(front, inverted, i / 10);
      const [x, y, z] = up!;
      expect(Math.hypot(x, y, z)).toBeCloseTo(1, 12);
      expect(z).toBeCloseTo(Math.cos((Math.PI * i) / 10), 12);
      expect(x * position[0] + y * position[1] + z * position[2]).toBeCloseTo(
        0,
        12,
      );
    }
  });

  it("orbits opposite views at constant radius and angular speed", () => {
    const track = new KeyframeTrack({
      duration: 2,
      keyframes: [
        { t: 0, pose: front },
        { t: 1, pose: back },
      ],
    });
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      const pose = interpolatePose(front, back, t);
      expect(track.sample(t)).toEqual(pose);
      const [x, y, z] = pose.position;
      expect(Math.hypot(x, y, z)).toBeCloseTo(10, 10);
      expect(Math.atan2(Math.abs(y), x)).toBeCloseTo(Math.PI * t, 10);
      expect(z).toBeCloseTo(0, 10);
    }
  });

  for (const [label, up, height] of [
    ["above the target", [0, 0, 1], 10],
    ["below the target", [0, 0, 1], -10],
    ["with Y up", [0, 1, 0], 10],
    ["on the equator", [0, 0, 1], 0],
  ] as const) {
    it(`keeps the screen horizontal axis continuous ${label}`, () => {
      const pose = (x: number, side: number): CameraPose => ({
        position: up[2] ? [x, side, height] : [x, height, side],
        target: [0, 0, 0],
        up,
      });
      // First segment of a three-key path, with the first neighbor clamped.
      const a = pose(10, 0);
      const b = pose(-10, 0);
      const neighbors = { beforeA: a, afterB: pose(0, 10) };
      const horizontal = (t: number) => {
        const sample = interpolatePose(a, b, t, neighbors);
        const view = new Vector3(...sample.target).subtractFromFloats(
          ...sample.position,
        );
        return Vector3.Cross(
          view,
          new Vector3(...(sample.up ?? up)),
        ).normalize();
      };
      const before = horizontal(0.5 - 1e-6);
      expect(Vector3.Dot(before, horizontal(0.5 + 1e-6))).toBeCloseTo(1, 5);
      expect(Vector3.Dot(before, horizontal(0.5))).toBeCloseTo(1, 5);
    });
  }

  it("changes radius monotonically around a moving target", () => {
    const end: CameraPose = { position: [2, 24, 6], target: [2, 4, 6], fov: 1 };
    const start = { ...front, fov: 0.6 };
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      const pose = interpolatePose(start, end, t);
      const [x, y, z] = pose.position;
      expect(pose.target).toEqual([2 * t, 4 * t, 6 * t]);
      expect(Math.hypot(x - 2 * t, y - 4 * t, z - 6 * t)).toBeCloseTo(
        10 + i,
        10,
      );
      expect(pose.fov).toBeCloseTo(0.6 + 0.4 * t, 10);
    }
    expect(interpolatePose(start, end, 0)).toStrictEqual(start);
    expect(interpolatePose(start, end, 1)).toStrictEqual(end);
  });

  it("passes continuously through each key even with unequal time spans", () => {
    const side: CameraPose = { ...front, position: [0, 10, 0] };
    const keys = [
      { t: 0, pose: front },
      { t: 0.2, pose: back },
      { t: 0.7, pose: side },
      { t: 1, pose: front },
    ];
    const track = new KeyframeTrack({ duration: 5, keyframes: keys });
    for (const { t, pose } of keys) {
      expect(track.sample(t)).toStrictEqual(pose);
      for (const dt of [-1e-9, 1e-9]) {
        const nearby = track.sample(t + dt);
        for (const axis of [0, 1, 2]) {
          expect(nearby.position[axis]).toBeCloseTo(pose.position[axis], 5);
        }
      }
    }
  });

  it("holds an identical pose between different neighbors", () => {
    const pose: CameraPose = { position: [3.1, -5, 2], target: [1, 2, 3] };
    expect(
      interpolatePose(pose, { ...pose }, 0.3, { beforeA: front, afterB: back }),
    ).toStrictEqual(pose);
  });

  it("uses linear motion if either camera is on its target", () => {
    const center: CameraPose = { position: [2, 4, 6], target: [2, 4, 6] };
    const neighbors = { beforeA: front, afterB: back };
    expect(interpolatePose(front, center, 0.25, neighbors).position).toEqual([
      8, 1, 1.5,
    ]);
    expect(interpolatePose(center, front, 0.75, neighbors).position).toEqual([
      8, 1, 1.5,
    ]);
  });
});
