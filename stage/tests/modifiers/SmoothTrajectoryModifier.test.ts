import {
  Block,
  Box,
  Cell,
  Frame,
  readWireFrame,
  writeWireFrame,
} from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import { loadTextTrajectory } from "../../src/io/reader";
import { SmoothTrajectoryModifier } from "../../src/modifiers/SmoothTrajectoryModifier";
import { createDefaultContext } from "../../src/pipeline/types";
import { System } from "../../src/system";
import { Trajectory } from "../../src/system/trajectory";
import { trajectoryObject } from "./trajectory_object";

function frameAt(positions: number | number[], ids?: bigint[]): Frame {
  const single = typeof positions === "number";
  const xs = single ? [positions] : positions;
  const frame = new Frame();
  const atoms = new Block();
  if (ids) atoms.set("id", BigUint64Array.from(ids));
  atoms.set("x", Float64Array.from(xs));
  atoms.set(
    "y",
    Float64Array.from(xs, (x) => (single ? 0 : -x)),
  );
  atoms.set(
    "z",
    Float64Array.from(xs, (x) => (single ? 0 : x + 2)),
  );
  atoms.set(
    "element",
    xs.map(() => "C"),
  );
  frame.set("atoms", atoms);
  return frame;
}

function xs(frame: Frame) {
  return Array.from(frame.get("atoms").copy("x") as Float64Array);
}

async function smooth(
  input: Frame,
  trajectory: Trajectory,
  index?: number,
  half = 1,
) {
  const mod = new SmoothTrajectoryModifier();
  mod.setWindowHalf(half);
  return mod.apply(
    input,
    createDefaultContext(input, trajectoryObject(trajectory), index),
  );
}

describe("SmoothTrajectoryModifier", () => {
  for (const mode of ["display", "reference", "read failure"]) {
    test(`wide streamed smoothing keeps the active box readable during ${mode}`, async () => {
      const trajectory = Trajectory.fromAsyncProvider({
        length: 41,
        async get(index) {
          if (mode === "read failure" && index === 20) {
            throw new Error("unreadable neighbor");
          }
          const input = frameAt(index);
          if (index === 0) {
            input.box = new Box(
              Cell.lengths(Float64Array.of(10, 10, 10)),
              new Float64Array(3),
              [true, false, true],
            );
          }
          return input;
        },
      });
      const system = new System();
      await system.setTrajectory(trajectory);
      expect(system.box?.pbc()).toEqual([true, false, true]);
      const index = mode === "reference" ? 30 : 0;
      const input = await trajectory.frame(index);
      const ctx = createDefaultContext(
        input,
        trajectoryObject(trajectory),
        index,
      );
      ctx.isReference = mode === "reference";
      const mod = new SmoothTrajectoryModifier();
      mod.setWindowHalf(mode === "reference" ? 10 : 20);
      if (mode === "read failure") {
        await expect(mod.apply(input, ctx)).rejects.toThrow(
          "unreadable neighbor",
        );
      } else {
        const out = await mod.apply(input, ctx);
        expect(out.get("atoms").view("x")[0]).toBe(index === 0 ? 10 : 30);
      }
      expect(trajectory.currentIndex).toBe(0);
      expect(system.box?.pbc()).toEqual([true, false, true]);
    });
  }

  test("averages neighboring frames", async () => {
    const frames = [frameAt(0), frameAt(3), frameAt(6)];
    const traj = new Trajectory(frames);
    const app = trajectoryObject(traj);

    const mod = new SmoothTrajectoryModifier();
    mod.setWindowHalf(1);
    // center frame index 1: avg of 0,3,6 = 3
    const out = await mod.apply(
      frames[1],
      createDefaultContext(frames[1], app, 1),
    );
    expect((out.get("atoms").view("x") as Float64Array)?.[0]).toBeCloseTo(3, 5);
  });

  test("windowHalf 0 is pass-through", async () => {
    const f = frameAt(5);
    const mod = new SmoothTrajectoryModifier();
    mod.setWindowHalf(0);
    const out = await mod.apply(
      f,
      createDefaultContext(f, trajectoryObject(new Trajectory([f])), 0),
    );
    expect((out.get("atoms").view("x") as Float64Array)?.[0]).toBeCloseTo(5, 6);
  });

  test("a failed neighbor read cannot yield a partial average", async () => {
    const first = frameAt(1);
    const trajectory = Trajectory.fromAsyncProvider({
      length: 2,
      async get(index) {
        if (index === 1) throw new Error("unreadable neighbor");
        return first;
      },
    });
    const app = trajectoryObject(trajectory);
    const mod = new SmoothTrajectoryModifier();
    await expect(
      mod.apply(first, createDefaultContext(first, app, 0)),
    ).rejects.toThrow("unreadable neighbor");
  });

  test("matches full-width IDs in current order and preserves the source frames", async () => {
    const a = 9007199254740992n;
    const b = a + 1n;
    const center = frameAt([30, 3], [b, a]);
    center.setMeta("step", 10n);
    center.box = new Box(
      Cell.lengths(new Float64Array([100, 100, 100])),
      new Float64Array(3),
      [true, true, true],
    );
    const extra = new Block();
    extra.set("value", new Float64Array([42]));
    center.set("extra", extra);
    const first = frameAt([1, 10], [a, b]);
    const last = frameAt([70, 9], [b, a]);
    const shuffled = new Trajectory([first, center, last]);
    const ordered = new Trajectory([frameAt([10, 1], [b, a]), center, last]);

    const out = await smooth(center, shuffled, 1);
    const atoms = out.get("atoms");
    const reference = await smooth(center, ordered, 1);
    for (const axis of ["x", "y", "z"]) {
      expect(atoms.copy(axis)).toEqual(reference.get("atoms").copy(axis));
    }
    for (const [i, x] of [110 / 3, 13 / 3].entries()) {
      expect((atoms.view("x") as Float64Array)[i]).toBeCloseTo(x, 8);
      expect((atoms.view("y") as Float64Array)[i]).toBeCloseTo(-x, 8);
      expect((atoms.view("z") as Float64Array)[i]).toBeCloseTo(x + 2, 8);
    }
    expect(Array.from(atoms.copy("id") as BigUint64Array)).toEqual([b, a]);
    expect(Array.from(atoms.copy("element") as string[])).toEqual(["C", "C"]);
    expect(Array.from(out.get("extra").copy("value") as Float64Array)).toEqual([
      42,
    ]);
    expect(out.getMeta("step")).toBe(10n);
    expect(out.box?.pbc()).toEqual([true, true, true]);
    expect(xs(first)).toEqual([1, 10]);
    expect(xs(center)).toEqual([30, 3]);
    expect(xs(last)).toEqual([70, 9]);
  });

  test("clips both ends and keeps row order when no frame has IDs", async () => {
    const frames = [frameAt([1, 9]), frameAt([3, 5]), frameAt([11, 3])];
    const traj = new Trajectory(frames);
    const first = await smooth(frames[0], traj, 0);
    expect(xs(first)).toEqual([2, 7]);
    traj.seek(2);
    const last = await smooth(frames[2], traj);
    expect(xs(last)).toEqual([7, 4]);
  });

  test("uses the pipeline input for the center and loads uncached neighbors", async () => {
    const reads: number[] = [];
    const traj = Trajectory.fromAsyncProvider({
      length: 3,
      async get(i) {
        reads.push(i);
        return frameAt([i, 12], [1n, 2n]);
      },
    });
    const center = frameAt([6, 7], [2n, 1n]);
    const out = await smooth(center, traj, 1);
    expect(xs(out)).toEqual([10, 3]);
    expect(reads).toEqual([0, 2]);
  });

  test("reports failed reads without publishing a partial mean", async () => {
    const center = frameAt([4]);
    const traj = Trajectory.fromAsyncProvider({
      length: 3,
      async get(i) {
        if (i === 2) throw new Error("decode failed");
        return frameAt([0]);
      },
    });
    await expect(smooth(center, traj, 1)).rejects.toThrow(
      /frame 2.*decode failed/i,
    );
    expect(xs(center)).toEqual([4]);
  });

  test("rejects an incomplete index when the next frame is still unknown", async () => {
    const traj = Trajectory.fromAsyncProvider({
      async get() {
        return frameAt([1]);
      },
    });
    traj.recordIndexedLength(2);
    await expect(smooth(frameAt([2]), traj, 1)).rejects.toThrow(
      /frame 2.*index/i,
    );
  });

  test("identifies incompatible frames instead of dropping them", async () => {
    const center = frameAt([3, 4], [10n, 20n]);
    const missingZ = frameAt([5, 6], [10n, 20n]);
    missingZ.get("atoms").renameColumn("z", "other");
    const bad = [
      missingZ,
      frameAt([5], [10n]),
      frameAt([5, 6], [10n, 30n]),
      frameAt([5, 6], [20n, 20n]),
      frameAt([5, 6]),
      frameAt([5, NaN], [10n, 20n]),
      new Frame(),
    ];
    for (const neighbor of bad) {
      await expect(
        smooth(center, new Trajectory([center, neighbor]), 0),
      ).rejects.toThrow(/Smooth trajectory.*frame 1/i);
    }
    for (const current of [frameAt([3, 4]), frameAt([3, 4], [20n, 20n])]) {
      await expect(
        smooth(current, new Trajectory([current, center]), 0),
      ).rejects.toThrow(/atom id/i);
    }
  });

  test("rejects null ID and coordinate cells even when their stored values look valid", async () => {
    const center = frameAt([1, 2], [10n, 20n]);
    const json = JSON.parse(
      new TextDecoder().decode(writeWireFrame(center, "json")),
    );
    for (const column of ["id", "x"]) {
      json.blocks.atoms.validity = { [column]: [true, false] };
      const neighbor = readWireFrame(JSON.stringify(json), "json");
      await expect(
        smooth(center, new Trajectory([center, neighbor]), 0),
      ).rejects.toThrow(/frame 1.*(atom ID|coordinates)/i);
    }
  });

  test("averages a lazy XYZ window larger than the reader cache", async () => {
    const xyz = Array.from(
      { length: 21 },
      (_, i) => `1\nstep ${i}\nC ${i} 0 0\n`,
    ).join("");
    const reader = loadTextTrajectory(xyz, "wide.xyz");
    try {
      const first = await reader.trajectory.frame(0);
      const out = await smooth(first, reader.trajectory, 0, 20);
      expect(xs(out)).toEqual([10]);
      expect(xs(first)).toEqual([0]);
    } finally {
      reader.dispose();
    }
  });

  test.each([
    { center: 10, half: 1, fail: false },
    { center: 10, half: 8, fail: false },
    { center: 0, half: 20, fail: false },
    { center: 20, half: 20, fail: false },
    { center: 0, half: 20, fail: true },
  ])(
    "keeps the active async frame readable for %j",
    async ({ center, half, fail }) => {
      const trajectory = Trajectory.fromAsyncProvider({
        length: 21,
        async get(i) {
          if (fail && i === 20) throw new Error("decode failed");
          const frame = frameAt([i], [7n]);
          if (i === center) {
            frame.box = new Box(
              Cell.lengths(new Float64Array([50, 50, 50])),
              new Float64Array(3),
              [true, true, false],
            );
          }
          return frame;
        },
      });
      trajectory.seek(center);
      const system = new System();
      await system.setTrajectory(trajectory);
      expect(system.box?.pbc()).toEqual([true, true, false]);
      const result = smooth(system.frame, trajectory, center, half);
      if (fail) {
        await expect(result).rejects.toThrow(/frame 20.*decode failed/i);
      } else {
        expect(xs(await result)).toEqual([10]);
      }
      expect(trajectory.currentIndex).toBe(center);
      expect(system.box?.pbc()).toEqual([true, true, false]);
      expect(xs(trajectory.currentFrame)).toEqual([center]);
    },
  );

  test("windowHalf 0 returns the input without reading neighbors", async () => {
    const input = frameAt([5]);
    const traj = Trajectory.fromProvider({
      length: 3,
      get() {
        throw new Error("unavailable");
      },
    });
    expect(await smooth(input, traj, 1, 0)).toBe(input);
    await expect(smooth(input, traj, 1)).rejects.toThrow(
      /frame 0.*unavailable/i,
    );
  });
});
